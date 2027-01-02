---
title: "Working in the monorepo"
description: "Repo layout, running Studio from source, tests, and the conventions the Jx monorepo enforces in CI."
code:
  - scripts/ci/affected.ts
  - scripts/test-affected.ts
  - scripts/lib/test-selection.ts
  - scripts/lib/test-graph.ts
  - scripts/check-release-parse.ts
  - scripts/publish-released.ts
  - scripts/addon-packages.ts
  - scripts/bench-build.ts
  - scripts/conformance/run.ts
  - packages/compiler-binding/scripts/build.ts
  - scripts/check-release-integrity.ts
  - scripts/docs/check-plans.ts
  - scripts/ci/approve-held-runs.ts
  - scripts/ci/no-credit-label.ts
  - scripts/check-schema-freshness.ts
  - packages/desktop/src/boot-probe.ts
  - packages/desktop/scripts/boot-probe-runner.ts
  - packages/test-support/src/preload.ts
  - packages/test-support/src/dom-equality.ts
  - packages/test-support/src/bun-pin.ts
  - packages/vscode/src/extension.ts
---

# Working in the monorepo

The Jx monorepo ([github.com/jxsuite/jx](https://github.com/jxsuite/jx)) is a Bun workspace.

## Layout

- `packages/` holds the `@jxsuite/*` core packages: runtime, compiler, schema, server, studio, ui, desktop, protocol, formulas, collab, ai, markup, import, starters, create, catalog, site, erase, content-mapper, compiler-binding, test-support.
- `packages/vscode` is the VS Code extension for `.jxn` files ([The VS Code extension](#the-vs-code-extension)). It is private, so it is not an npm package and no release versions it.
- `extensions/` holds the extension packages built on the public hooks, from parser (Markdown/CSV formats and content) and connector (databases) to auth, search, feed, email, commerce and storage ([First-party extensions](/docs/extending/extensions/first-party) lists them all).
- `specs/`: the numbered specifications. These are the living source of truth: consult and update them **before** implementing a feature.
- `plans/`: transient implementation plans, one per open item in a draft spec. A plan claims the spec sections it closes, names the plans it requires, and is deleted in the pull request that lands it. `plans/README.md` is the contract; `bun run plans:status` prints what is ready to work on, and `bun run plans:check` gates the lot in CI.
- `sites/`: real sites built with Jx, including jxsuite.com.
- `docs/`: this documentation (see [Contributing to these docs](/docs/extending/contributing/docs)).

## Everyday commands

- `bun install`: set up the workspace.
- `bun run dev`: start the dev server and open Studio in a browser. A browser window has no **Open Project**; add `?project=` and a project folder's absolute path to the address instead, as in `http://localhost:3000/packages/studio/index.html?project=~/Sites/my-site`.
- `bun test --isolate` (per package): the supported test mode; plain `bun test` has known order-dependent failures.
- `bun run test:affected`: run only the tests your diff can fail ([Running the tests a change can fail](#running-the-tests-a-change-can-fail)).
- `bun run verify`: lint, the non-null assertion budget, the type-aware lint, both typechecks and `test:affected`. This is the check to run before pushing. `bun run all-the-things` builds every bundle and runs every suite, and is rarely what you need.
- `bun run typecheck`, `bun run lint`, `bun run format`: tsgo, oxlint (all categories at error), oxfmt.
- `bun run typecheck` reads `tsconfig.typecheck.json`, which is `tsconfig.json` plus the content mapper, so a test that imports a `.jxn` class file sees its types. The mapper stays out of `tsconfig.json` because it needs `--runExternalCode`, and the type-aware lint (`bun run lint:typecheck`) and an untrusted editor open `tsconfig.json` without that flag.
- `bun run typecheck:jxn`: `tsc` over the scripts and function bodies of the repository's `.jxn` documents, through `@jxsuite/content-mapper` ([Type checking](/docs/framework/concepts/type-checking)). It has a `tsconfig.jxn.json` of its own because it needs `--runExternalCode`.
- `bun run lint` also runs the [ai-deslop](https://github.com/maharshi365/deslop) rules, which reject unchecked type assertions, `unknown` parameters and returns, runtime `typeof` branching outside type guards, and duplicate constants and types. `bun run lint:typecheck` is the type-aware pass (deprecated APIs, unnecessary conditions, floating promises, unsafe `any` flow). Both run at error in CI, and neither is turned off for tests or scripts; `.oxlintrc.json` explains each choice.
- `bun run nonnull:check` holds each workspace's count of non-null assertions (`x!`) in `src/` to a budget in `scripts/non-null-budget.json`. The lint rule for them stays off, because converting every existing site to a guard is a refactor rather than a lint fix, so the budget is a ratchet instead: a count above it fails, and a count below it passes and prints the lower number. `bun run nonnull:sync` lowers the committed budgets and never raises them; raising one is a hand edit the pull request has to argue for.

## The Rust core

Part of the compiler is written in Rust and loaded as a native addon. Today that is the image encoder. It lives in `packages/compiler-binding`, which holds both the Cargo workspace (`crates/`) and the small package that finds and loads the built file.

- `bun run build:addon` compiles it and puts `jx-compiler.<platform>.node` in that package. `bun run build` runs it first.
- You need Rust and `nasm` for that. The Nix dev shell provides both. Elsewhere, install Rust with rustup, which reads the pinned version from `packages/compiler-binding/rust-toolchain.toml`, and install `nasm` from your package manager.
- A build that optimizes an image fails without the addon, and the error names the command above. A site with no images never loads it.
- Test suites do not need it. Every suite except that package's own and the desktop app's replaces the addon with a double, so `bun run verify` works on a machine with no Rust unless your change reaches one of those two.
- A pull request that changes `packages/compiler-binding` builds the addon for all eight platforms a release ships, and loads it on the six that a CI runner can execute. You do not need to cross-compile locally.

The UI kit's compiled distribution (`bun run build:ui`) is also built on a Windows runner by any pull request that changes the kit, the compiler, what they import or the build script, because a desktop release builds it there and a path that is fine on Linux can be a syntax error in a generated module on Windows. You do not need a Windows machine to find out.

- After changing a crate, run `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo test --workspace --locked` from `packages/compiler-binding`. CI runs the same three.

Two tools measure a change to the compiler, and both work on every project in the repository (the starters, the sites and `examples`):

- `bun run conformance` builds each project, opens its pages in Chromium and records what the browser ends up with: the DOM with each element's geometry and computed style, the accessibility tree, console and network errors, the effect of clicking controls, and a screenshot. `capture` writes a recording, `compare` reports the differences between two, and `self` records the same tree twice to prove the tool repeats itself. Use it when a change replaces part of the compiler, to show the pages still behave the same. `scripts/conformance/README.md` has the details.
- `bun run bench:build` times a cold and a warm build of each project, split into the phases of the build. Run it before and after on the same machine; the numbers mean nothing across machines.
- `bun bench/project-state/run.ts` times the project state host (`specs/project-state.md` §13.2) on a generated 10,000-file project: indexing, then a burst of 1,000 conditional writes and a burst of 1,000 external changes. It runs under Bun, the dev server's runtime. Run it under Node, the desktop backend's, with `node node_modules/.bin/jiti bench/project-state/run.ts`. It is wall-clock, not part of CodSpeed; the numbers mean nothing across machines.

Every dependency of a crate must be Rust itself, with no C library linked in. That is what lets the addon load on any system without installing anything beside it.

## The VS Code extension

`packages/vscode` gives VS Code the `.jxn` language: a TextMate grammar, completion from a project's schemas, and the registration that sends a `.jxn` file to TypeScript's language server ([Type checking](/docs/framework/concepts/type-checking#in-vs-code)). It is not published to the Marketplace, so run it from your checkout:

```bash
bun run --cwd packages/vscode build
code --extensionDevelopmentPath="$PWD/packages/vscode" path/to/a/project
```

The build writes two files, which are the only code the packed extension holds: `dist/extension.cjs`, the extension itself, and `dist/mapper.mjs`, a bundle of `@jxsuite/content-mapper` for a `.jxn` file no `tsconfig` reads. Neither is committed.

Completion asks the reader Studio's Code view asks (`completeJxn` in `@jxsuite/schema`), so a change to what is offered is made there once and tested there. The `vscode` module exists only inside the editor, so each test hands `mock.module("vscode", …)` the fake in `tests/_fake-vscode.ts` before it imports the module under test. The grammar is tested by tokenizing with `vscode-textmate`, the library VS Code itself uses.

## Testing policy

Every package keeps full unit-test coverage, enforced per file by each package's `bunfig.toml` thresholds plus a manifest check that fails CI when a source file is never imported by any test. New source files ship with tests in the same PR.

**One Bun version.** CI installs exactly the version in `.bun-version` at the repository root, in every workflow, through `.github/actions/setup-bun`. Coverage figures and test output can move between Bun patch releases, so a different local Bun can disagree with CI. When yours differs, the test run prints one warning line naming both versions and carries on. It never fails the run: where the temporary directory cannot be written, the line repeats per test file instead.

**The shared test preload.** Every package whose tests use happy-dom preloads `@jxsuite/test-support/preload` from its `bunfig.toml`. It prints a DOM node as one line in a failure message, and it refuses deep equality on a DOM node: `toEqual`, `toStrictEqual`, `toMatchObject` and `toContainEqual` throw at once when either side is a node or holds one, inside class instances (an event, a mutation record) as well as plain objects and arrays. So do `toHaveProperty(path, value)` when the compared value holds a node, and `toHaveBeenCalledWith` and its last-call and nth-call forms when an argument or a call their failure would print holds one. Bun's diff printer can hang for minutes on a live UI-kit element, so the refusal is what keeps one bad assertion from stalling a CI job. Compare nodes with `toBe` (a recorded argument as `mock.calls[0][0]`), or a list of nodes with `identities()`:

```ts
import { identities } from "@jxsuite/test-support/inspect-dom";

expect(identities(seen)).toEqual(identities([first, second]));
```

## Running the tests a change can fail

The repository holds about 1,600 test files, and most changes can fail only a fraction of them. `bun run test:affected` works out which:

```bash
bun run test:affected                # your branch and working tree against origin/main
bun run test:affected --list         # print the selection and run nothing
bun run test:affected --base HEAD~1  # compare against a different commit
bun run test:affected --staged       # only what is staged
bun run test:affected -- --bail      # pass arguments through to bun test
```

It decides in two steps. First it asks the same script CI uses which workspaces each changed file reaches ([What CI runs, and when](#what-ci-runs-and-when)). Then, inside each of those workspaces, it follows the import statements from every test file and keeps the tests that reach a changed file. A test that reads the filesystem, starts a process or computes an `import()` specifier is always kept, because it can depend on a file it never imports.

Some changes run a workspace's whole suite, because imports cannot say who reads the file:

- a file no module imports, such as a fixture, a data file or a deleted file;
- a workspace's `package.json`, `bunfig.toml` or `tsconfig`;
- a file that reaches the workspace through an edge declared in `scripts/ci/affected.ts`, such as `specs/schema.md`, whose key list a `packages/schema` test holds to the schema.

A file that holds only types selects nothing. No test can load it, and `bun run typecheck` is what checks it.

:::doc-note
`test:affected` is a fast answer, not the final one. It runs without coverage, so it cannot tell you a file fell below its workspace's threshold, and a test can still depend on code that source loads by a computed path. CI runs every affected workspace whole, with coverage. Run `bun test --isolate --coverage` in the workspace when coverage is the question.
:::

How much it saves depends on the change. A file deep in a package that few tests import selects a handful of test files. A file in Studio's core selects most of Studio's suite, because most Studio tests mount the application through one shared harness and really do load it.

## What CI runs, and when

A pull request runs the checks its diff can actually fail. The test matrix is **derived** from the workspace dependency graph, with no hand-written list behind it, so adding a package cannot leave it untested.

To see what your working diff would trigger, before pushing:

```bash
git diff --name-only origin/main... | bun scripts/ci/affected.ts --stdin
```

Three rules decide the scope:

- **A changed package retests its dependents.** Every `@jxsuite/*` package resolves to its `src/` and CI never builds first, so a change to `schema` is observable in every suite downstream of it.
- **Some suites read files outside their own workspace.** Those edges cannot be seen in a `package.json`, so they are declared in `scripts/ci/affected.ts`, each one naming the test file that proves it. Such an edge retests only that one suite, not everything downstream of it. The ones that exist today are listed in that file.
- **An unrecognised path runs everything.** A new top-level directory costs one full run until someone classifies it, which is the safe direction to be wrong in.

Pushes to `main`, the nightly cron, and manual dispatch are never gated: they always run the full matrix. That is the safety net if a rule above has gone stale, and it keeps each package's coverage baseline current.

`lint`, both typechecks and all the docs and schema gates run **unconditionally**, in one `checks` job. Each is a few seconds and a fresh CI job costs longer than that to start, so gating them would spend more time than it saves.

**Interaction-performance gate**: `.github/workflows/studio-perf.yml` traces Studio headless with `bun run perf:studio`. On PRs touching Studio, the UI kit or the runtime it is a same-runner A/B: the job builds the PR's merge base beside the PR, serves both, and interleaves five repetitions of every scenario between the two builds. Each scenario gets a fresh browser on each side. The gate fails on wall time or main-thread work (scripting, style and layout together), and only when the PR's median is more than 20 % and 25 ms above the base's and the repetitions separate (a one-sided Mann-Whitney test, p < 0.05). The three components are reported beside them as diagnostics. A scenario the base does not have yet is held to the ceilings in `scripts/perf/budgets.json` instead. A scenario that throws on either build, or whose command the PR no longer declares, fails the gate rather than leaving it. The A/B table is the job summary, and the failure names the scenario, the metric and the hottest source files. Nightly on `main`, the job compares against the tracked `scripts/perf/baseline.json` to watch for drift and uploads a fresh baseline captured on the runner. The comparison only fails the run when the baseline was captured under the current analyzer version; an older one is report-only. That `baseline.json` is only ever replaced from such a CI artifact, never from your machine; `scripts/perf/REPORT.md` has the adoption steps.

**Desktop boot probe**: a packaged desktop window can be booted and checked locally. After `bun run desktop:build -- --dir`, `bun run --cwd packages/desktop boot-probe electron` launches the unpacked app with `JX_STUDIO_BOOT_PROBE` pointing at a report file. The app writes every request its window's adapter sends to its backend, quits once Studio asks for its settings, and the command fails unless Studio reached the backend through the window. A failed run leaves the launcher's log and, on Linux and macOS, a screenshot of the window in the output directory. No CI job runs it yet.

**Function benchmarks**: `.github/workflows/codspeed.yml` runs `bun run bench` on every pull request and on `main`, and CodSpeed comments on the pull request with a per-benchmark comparison against `main`. The benchmarks live in `bench/*.bench.ts` and cover hot paths in the runtime (expressions, CSS, pointers), the compiler's static output, collab diffing and markup conversion. CodSpeed's CPU simulation counts instructions rather than timing them, so results stay stable on shared runners. It is the one place the repository runs under Node: CodSpeed's JavaScript integration depends on V8 internals, so the benchmarks use `vitest bench`, and Bun still does the install and every test. Vitest 5 hands benchmarks to a test through its `bench` fixture: each group is a `test()` named for the area, which passes two or more `bench()` registrations to `bench.compare()`, or calls `bench(...).run()` when it holds one. The test name becomes the group in CodSpeed's benchmark id, so renaming one starts a new history. Add a benchmark to the file for its package, or start a new `bench/<area>.bench.ts`. Run the set locally with `bun run bench` (it needs Node on your path); outside CI the plugin reports timings only.

:::doc-note
`ci` is the aggregate job. It passes when every other job either succeeded or was skipped, and fails if any failed or was cancelled. A job your diff never reached leaves the run green.
:::

**The `no-credit` label.** A merged pull request earns its author contributor credit ([`CONTRIBUTING.md`](https://github.com/jxsuite/jx/blob/main/CONTRIBUTING.md)), unless it carries this label. `.github/workflows/no-credit-label.yml` applies it when the matrix above would run no tests for the diff, by asking the same `decide()` the matrix uses. It takes back a label it applied once the pull request reaches the tests, and it never removes one a maintainer applied. The label has to be there before the merge.

## Generated files are fixed for you, not failed at you

Every `*schema.json` in this repository is a build output that happens to be committed (the core schemas under `packages/schema/`, plus the `project.schema.json` / `document.schema.json` pair in each project root). They are committed because editors, `jx validate` and published npm packages read them off disk. Nobody writes them by hand.

They have a CI lane that **regenerates and pushes the result to your branch** rather than turning red and waiting for you: `.github/workflows/schemas.yml` runs the generators and comments with the JSON Pointers that moved, naming `+ /$defs/ClassMethodDef/properties/role/enum/mount` instead of leaving 500 KB of diff to read.

:::doc-note
A lane's commit is authored by `github-actions[bot]`, and the repository holds every workflow run on a bot-authored commit until it is approved, `ci` included. The schemas, spec-release and `bun.nix` lanes each approve the runs their own push queues (`scripts/ci/approve-held-runs.ts`), so the pull request keeps reporting. If it reads BLOCKED with nothing red after a regeneration, look at the lane's comment: when the approval was refused, the comment names the held runs and the one-line `gh api` command that releases each of them.
:::

The screenshots under `docs/images/` are build outputs too, and they are **not** committed. Nothing reads a picture off disk except the site build, so `.github/workflows/screenshots.yml` captures them where they are needed: on a pull request it reports which images changed and the docs pages each appears on, and for a release it captures the tree being published. See [Screenshots](/docs/extending/contributing/docs#screenshots).

Locally the same two commands do the same work:

```bash
bun run schema:verify   # is every committed schema what its generator produces?
bun run schema:sync     # regenerate the stale ones
```

:::doc-warning
Never hand-edit a committed schema. The next run of the generator overwrites it, and CI will notice. If a pointer in the comment is not a change you meant to make, the fix belongs in the generator or in the source it reads.
:::

Three things make a schema go stale, and only one of them is forgetting to run the generator. The commonest is a **dependency bump**: the core schema injects web-standards data read at generation time from `@webref/css`, `@webref/elements` and `@webref/idl`, so bumping one rewrites the committed core by construction. That is why this lane runs on Dependabot's branches too. The third is a **merge race**: two branches can each be green alone and stale together when one moves the core and the other regenerates a project root before it lands. Git merges that without a conflict and no per-branch check can see it, so the lane also watches `main` and opens a pull request when it finds drift there.

`bun run schema:verify` still blocks in CI. The lane cannot push to a fork, and a required check is what keeps a stale schema off `main` when it cannot.

A third committed build output follows the same shape: `packages/catalog/catalog.json`, the list of first-party extensions Studio offers, generated from every `extensions/*/jx-extension.json` and the class descriptors it names.

```bash
bun run catalog:verify  # is the catalogue what the extensions tree produces?
bun run catalog:sync    # regenerate it
```

It is its own gate rather than part of `schema:verify`, which derives its file set from tracked `*schema.json` and would never see this artifact. It also refuses to build at all when a package's `exports` map omits `./jx-extension.json`, or when the first-party docs page does not document an extension: both are conditions that would ship a catalogue entry nobody could act on.

## Releases, branches, and template versions

Versions are release-please's job. Every publishable workspace is a component in `release-please-config.json` with a matching `.release-please-manifest.json` entry, and both lists are **derived-checked** by `scripts/release-config.test.ts`. A package that is publishable but unlisted is never versioned, tagged or published, and nothing else in the pipeline can notice. Two extensions sat in exactly that state before the check existed.

**Only the desktop app is a GitHub release.** Every other component is a git tag (`runtime-v9.0.0`) and a changelog entry, not an entry on the Releases page, so that page is the list of desktop builds with their installers. The config marks every component `draft` with `force-tag-creation` at the root and `packages/desktop` alone opts out, so a package you add is quiet by default. release-please creates the tag and a draft release, and the release workflow deletes the draft and keeps the tag. To read what changed in a library, use its `CHANGELOG.md` or the tag's commit. `bun run release:integrity` checks that every version in the manifest has what its component owes: a published release for desktop, a tag for the rest.

A new package enters the manifest at `0.0.0`, which release-please reads as "no release yet", and names its first version with `initial-version` in its config entry (`0.1.0` for a pre-1.0 package; release-please's default is `1.0.0`). The integrity gate (`bun run release:integrity`) skips a `0.0.0` entry for the same reason: it claims nothing until the first release pull request lands. Seeding the manifest with a version that was never released is the other way round, and it is how `packages/catalog` came to claim a `0.1.0` no release ever shipped.

A new package also needs a **trusted publisher on npm** before its first release, naming the `jxsuite/jx` repository and the workflow `release-please.yml`. Publishing authenticates through OIDC with no token, and npm refuses a package it has no trusted publisher for with `E404 Not Found` on the `PUT`. The publish job attempts every released package even when one fails, lists each outcome in its job summary, and files the unpublished ones on the `release-incomplete` issue with the command that publishes them:

There is one exception to attempting everything. The addon ships as one package per platform, and the compiler lists them as optional dependencies, so a compiler published without them would install and then fail the first build that has an image. When npm refuses any platform package, `@jxsuite/compiler-binding` and `@jxsuite/compiler` are held back and reported with the rest. Each platform package is a package of its own, so each needs its own trusted publisher.

```sh
gh workflow run release-please.yml -f backfill_paths='["packages/runtime"]' -f backfill_sha=runtime-v5.0.0
```

That dispatch skips release-please and runs only the npm publish. The packages and their versions come from the commit or tag you name, and the publish scripts come from the branch you dispatch on, so a tag older than the scripts still works. It goes through `release-please.yml` rather than `publish.yml` because npm matches the trusted publisher against the workflow that requested the token. A version already on npm is skipped, so a backfill of something that was never missing does nothing.

**Every commit message must be one release-please can parse.** It drops a message its parser rejects from every component at once, with no changelog line and no version bump, and says so only in a debug log. A body line that opens with a call nested inside a call, such as `` `toBe(strip())` printed… ``, is enough. `checks` parses every commit on the pull request and, unless the pull request is an AutoCraft integration batch (those land by fast-forward, so no squash message reaches `main`), the squash message, which is the pull request title (`bun run release:parseable` runs the commit half locally, and the commit hook runs it as you commit). To fix a failure, reword the line it names, or add a block to the pull request description that release-please reads instead of every commit message:

```text
BEGIN_COMMIT_OVERRIDE
feat(runtime): one conventional commit per paragraph

fix(site): another one
END_COMMIT_OVERRIDE
```

Then re-run the check. The same block on an already-merged pull request, followed by `gh workflow run release-please.yml`, puts a dropped change back into the next release.

Two branches:

- **`main`** is the trunk. Every PR targets it, and it is the tip of development.
- **`release`** holds only released code. CI fast-forwards it to each `desktop-v*` release commit, but only after that release's installers are attached and `nix build` succeeds at the tag. It is what a NixOS user pins (`nix run github:jxsuite/jx/release`), so it must never point at a tree that does not build. Nothing pushes to it by hand.

  The release builds the flake on **two** architectures. Only the x86_64 leg gates the branch; the aarch64 leg is advisory, because it had never been built before and a failure there must not strand the users who do have a working architecture. Promoting it is a one-line change to `advance-release-branch`'s `needs`, and it should happen once arm has been green for a few releases.

  **`release` is also what jxsuite.com serves.** The site deploys from the released tree, so the documentation a visitor reads always describes the app they can actually download. The trade is deliberate and worth knowing before you write docs: a page merged to `main` is not public until the desktop component next releases. Pull requests and `main` still build the site; they just publish nothing. Breakage surfaces when you cause it, not on release day. To ship documentation ahead of a release, dispatch **Deploy jxsuite.com** manually with `ref: main`.

  Neither the release deploy nor the `release` push is triggered by watching the branch. CI moves `release` with a plain `GITHUB_TOKEN` push, and pushes made with that token do not start workflows. So `deploy-site.yml` is a `workflow_call` that release-please invokes, exactly like the npm publish and the desktop bundlers. An `on: push: branches: [release]` trigger would look correct and never fire once.

### Template dependency ranges are generated

Two places ship `@jxsuite/*` version ranges to people outside this repo, and neither is a workspace, so `bun install` never resolves them:

- `packages/starters/sites/*/package.json`: `@jxsuite/starters` publishes `sites/`, so these are the ranges a scaffolded project installs, and the ones Studio installs when it iterates a starter.
- `packages/create/template-versions.json`: the ranges `create` stamps into every project it generates, including starter clones, whose `package.json` it rebuilds from scratch.

Both are **generated**. `bun run templates:check` blocks in CI; `bun run templates:sync` is the fixer. Never hand-edit `template-versions.json`.

Each starter also ships a generated `package-lock.json`, so a scaffolded project's first dependency edit does not resolve the whole tree. `bun run starters:lock:sync` regenerates them from the public registry; run it after a release publishes new `@jxsuite/*` versions. `bun run starters:lock:check` blocks in CI when a lockfile is missing, is not lockfileVersion 3, or no longer locks the declared dependency names. It only reports a trailing range, because the release commit moves the ranges before the versions exist on npm.

Keeping them current at release time is release-please's `extra-files`, which rewrites both surfaces **inside the release commit**, so the tree that gets published already carries the right ranges. A jsonpath addressing a scoped key must use the `[?(@property === '@jxsuite/x')]` filter form. The bracket form throws when a section exists without that key, which aborts the run and produces no release PR for any package. A test pins the spelling.

Left to drift, these ranges do more than annoy: a starter naming a version that was never published is one a user cannot install at all, and opening it in Studio raises a dependency-update dialog whose underlay covers the canvas, which is how that dialog ended up baked into 33 committed screenshots.
