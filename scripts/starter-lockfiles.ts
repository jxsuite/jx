/**
 * Every starter under `packages/starters/sites/*` ships a `package-lock.json` (lockfileVersion 3).
 *
 * WHY. A project created from a starter gets its first dependency edit (Studio's Dependencies
 * panel: add, remove, set versions) from npm's Arborist in lockfile-only mode. Without a lockfile
 * Arborist resolves the whole tree from the registry first: about 200 packuments and 10–31 s,
 * measured in the cloud package container. With one it fetches about one packument per edited
 * dependency. `@jxsuite/starters` publishes `sites/` (and the cloud's starter manifests are packed
 * from that tarball), so the committed lockfile is what every new project starts with.
 *
 * WHY IT MAY LAG. Each starter's `@jxsuite/*` ranges are rewritten by release-please inside the
 * release commit (`check-template-versions.ts`), before those versions exist on npm, so the release
 * pull request cannot carry a lockfile that resolves them. A lockfile whose root ranges trail
 * `package.json` is still cheap: Arborist keeps every locked node that satisfies its edge and
 * re-resolves only the root edges that moved and what they newly pull in. So the gate below blocks
 * on what a stale lockfile cannot fix (missing, wrong format, a dependency added or dropped) and
 * only REPORTS range drift; `bun run starters:lock:sync` after a release brings them current.
 *
 * Usage: bun scripts/starter-lockfiles.ts # the gate bun scripts/starter-lockfiles.ts --fix #
 * regenerate every lockfile from the public registry
 */

import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { isJsonObject, isNumber, isString } from "@jxsuite/schema/guards";
import type { JsonValue } from "@jxsuite/schema/types";

const REPO_ROOT = resolve(import.meta.dir, "..");

/** The directory whose children are the published starter roots. */
export const STARTERS_DIR = "packages/starters/sites";

/** Pinned so a developer's mirror or proxy never ends up in a committed `resolved` URL. */
export const REGISTRY = "https://registry.npmjs.org/";

export const LOCKFILE = "package-lock.json";

const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
type Section = (typeof SECTIONS)[number];

/** The members of a manifest (or a lockfile's root package entry) this script reads. */
export type DependencyBags = Partial<Record<Section, Record<string, string>>>;

export interface LockfileProblem {
  /** `missing`, `format` and `deps` block; `drift` is reported and tolerated. */
  kind: "missing" | "format" | "deps" | "drift";
  message: string;
}

/** Specifiers no registry resolves; a starter that uses one cannot ship a registry lockfile. */
const LOCAL_PROTOCOL = /^(workspace|file|link|portal):/;

/**
 * The dependency specs that keep a starter from getting a registry lockfile.
 *
 * @param manifest - The starter's `package.json`
 */
export function localSpecs(manifest: DependencyBags): string[] {
  return SECTIONS.flatMap((section) =>
    Object.entries(manifest[section] ?? {})
      .filter(([, spec]) => LOCAL_PROTOCOL.test(spec))
      .map(([name, spec]) => `${name}@${spec}`),
  );
}

/** What the gate reads from a `package-lock.json`, parsed at the file boundary. */
export interface LockfileSummary {
  /** `lockfileVersion`, or `null` when it is absent or not a number. */
  lockfileVersion: number | null;
  /** The lockfile's root package entry (`packages[""]`), or `null` when it has none. */
  root: DependencyBags | null;
}

/** Keep only the string-valued members of a dependency section. */
function stringBag(value: JsonValue | undefined): Record<string, string> | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const bag: Record<string, string> = {};
  for (const [name, spec] of Object.entries(value)) {
    if (isString(spec)) {
      bag[name] = spec;
    }
  }
  return bag;
}

/**
 * Parse the members of a lockfile the gate compares.
 *
 * @param text - The lockfile's contents
 */
export function parseLockfile(text: string): LockfileSummary {
  const parsed: JsonValue = JSON.parse(text);
  if (!isJsonObject(parsed)) {
    return { lockfileVersion: null, root: null };
  }
  const { lockfileVersion: version, packages } = parsed;
  const rootEntry = isJsonObject(packages) ? packages[""] : undefined;
  let root: DependencyBags | null = null;
  if (isJsonObject(rootEntry)) {
    root = {};
    for (const section of SECTIONS) {
      const bag = stringBag(rootEntry[section]);
      if (bag) {
        root[section] = bag;
      }
    }
  }
  return { lockfileVersion: isNumber(version) ? version : null, root };
}

/**
 * Compare a starter's manifest with its lockfile.
 *
 * @param manifest - The starter's `package.json`
 * @param lock - The parsed lockfile, or `undefined` when there is none
 */
export function compareLockfile(
  manifest: DependencyBags,
  lock: LockfileSummary | undefined,
): LockfileProblem[] {
  if (lock === undefined) {
    return [{ kind: "missing", message: `no ${LOCKFILE}` }];
  }
  if (lock.lockfileVersion !== 3) {
    return [
      {
        kind: "format",
        message: `lockfileVersion is ${String(lock.lockfileVersion)}; wanted 3`,
      },
    ];
  }
  if (lock.root === null) {
    return [{ kind: "format", message: `no root entry (packages[""])` }];
  }
  const problems: LockfileProblem[] = [];
  for (const section of SECTIONS) {
    const want = manifest[section] ?? {};
    const have = lock.root[section] ?? {};
    const added = Object.keys(want).filter((name) => !(name in have));
    const dropped = Object.keys(have).filter((name) => !(name in want));
    if (added.length > 0 || dropped.length > 0) {
      const parts = [
        added.length > 0 ? `not locked: ${added.join(", ")}` : "",
        dropped.length > 0 ? `locked but not declared: ${dropped.join(", ")}` : "",
      ].filter(Boolean);
      problems.push({ kind: "deps", message: `${section} ${parts.join("; ")}` });
    }
    for (const [name, range] of Object.entries(want)) {
      const locked = have[name];
      if (locked !== undefined && locked !== range) {
        problems.push({
          kind: "drift",
          message: `${section}.${name} is "${range}" but locked as "${locked}"`,
        });
      }
    }
  }
  return problems;
}

/** Problems that a lagging lockfile cannot excuse. */
export function blocking(problems: readonly LockfileProblem[]): LockfileProblem[] {
  return problems.filter((p) => p.kind !== "drift");
}

/**
 * The starter roots that declare dependencies, in name order.
 *
 * @param root - The repository root
 */
export function starterRoots(root: string = REPO_ROOT): string[] {
  const dir = join(root, STARTERS_DIR);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => existsSync(join(path, "package.json")))
    .toSorted();
}

/** Read a starter's manifest. */
export function readManifest(starter: string): DependencyBags {
  /* SAFETY: a starter's package.json is a manifest npm installs from, so a dependency section is a
   * name → range map; nothing below writes it back. */
  return JSON.parse(readFileSync(join(starter, "package.json"), "utf8")) as DependencyBags;
}

/** Read a starter's lockfile, `undefined` when it has none. */
export function readLockfile(starter: string): LockfileSummary | undefined {
  const path = join(starter, LOCKFILE);
  return existsSync(path) ? parseLockfile(readFileSync(path, "utf8")) : undefined;
}

/**
 * Regenerate one starter's lockfile from the public registry.
 *
 * Runs in a scratch directory holding only the manifest, so no workspace, `.npmrc` or stale
 * `node_modules` above or inside the starter can steer the resolution. The previous lockfile is NOT
 * carried over: this is a fresh resolution against what is published now.
 *
 * @param starter - Absolute starter root
 */
export function regenerate(starter: string): void {
  const scratch = mkdtempSync(join(tmpdir(), "jx-starter-lock-"));
  try {
    copyFileSync(join(starter, "package.json"), join(scratch, "package.json"));
    const result = Bun.spawnSync(
      [
        "npm",
        "install",
        "--package-lock-only",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--lockfile-version=3",
        `--registry=${REGISTRY}`,
      ],
      { cwd: scratch, stdout: "pipe", stderr: "pipe" },
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `npm install --package-lock-only failed for ${relative(REPO_ROOT, starter)}:\n` +
          `${result.stderr.toString()}`,
      );
    }
    copyFileSync(join(scratch, LOCKFILE), join(starter, LOCKFILE));
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  const fix = process.argv.includes("--fix");
  const roots = starterRoots();
  let failed = 0;
  let drifted = 0;

  for (const starter of roots) {
    const rel = relative(REPO_ROOT, starter);
    const manifest = readManifest(starter);
    const local = localSpecs(manifest);
    if (local.length > 0) {
      console.log(`skip  ${rel}: no registry lockfile for ${local.join(", ")}`);
      continue;
    }
    if (fix) {
      regenerate(starter);
      console.log(`wrote ${rel}/${LOCKFILE}`);
      continue;
    }
    const problems = compareLockfile(manifest, readLockfile(starter));
    for (const p of problems) {
      console[p.kind === "drift" ? "log" : "error"](
        `${p.kind === "drift" ? "drift" : "✗    "} ${rel}: ${p.message}`,
      );
    }
    failed += blocking(problems).length > 0 ? 1 : 0;
    drifted += problems.some((p) => p.kind === "drift") ? 1 : 0;
  }

  if (fix) {
    process.exit(0);
  }
  if (failed > 0) {
    console.error(
      `\n${failed} starter lockfile(s) are missing or do not lock the declared dependencies. ` +
        "Run `bun run starters:lock:sync` (it resolves against the public npm registry).",
    );
    process.exit(1);
  }
  const tail =
    drifted > 0
      ? `; ${drifted} trail a released range (expected after a release; ` +
        "`bun run starters:lock:sync` refreshes them)."
      : ".";
  console.log(
    `starter-lockfiles OK: ${roots.length} starter(s) ship a lockfile for their dependencies${tail}`,
  );
}
