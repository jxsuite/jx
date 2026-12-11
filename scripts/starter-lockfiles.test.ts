/**
 * The gate blocks on what a lagging lockfile cannot fix and tolerates what it can: release-please
 * moves a starter's `@jxsuite/*` ranges before those versions exist on npm, so range drift is the
 * normal state between a release and the next `bun run starters:lock:sync`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import type { DependencyBags, LockfileProblem } from "./starter-lockfiles.ts";
import {
  blocking,
  compareLockfile,
  LOCKFILE,
  localSpecs,
  parseLockfile,
  readLockfile,
  readManifest,
  STARTERS_DIR,
  starterRoots,
} from "./starter-lockfiles.ts";

const MANIFEST: DependencyBags = {
  dependencies: { "@jxsuite/parser": "^5.3.0" },
  devDependencies: { "@jxsuite/compiler": "^11.2.1" },
};

function lockText(root: DependencyBags, lockfileVersion = 3): string {
  return JSON.stringify({ lockfileVersion, packages: { "": root } });
}

/** Every problem the gate reports for `MANIFEST` against this lockfile text (none = no file). */
function problemsFor(text?: string): LockfileProblem[] {
  const lock = text === undefined ? text : parseLockfile(text);
  return compareLockfile(MANIFEST, lock);
}

function kinds(problems: LockfileProblem[]): string[] {
  return problems.map((p) => p.kind);
}

/** The kinds of the problems that block, for `MANIFEST` against this lockfile text. */
function blockingKinds(text?: string): string[] {
  return kinds(blocking(problemsFor(text)));
}

describe("compareLockfile", () => {
  test("a lockfile that locks the declared ranges is clean", () => {
    expect(problemsFor(lockText(MANIFEST))).toEqual([]);
  });

  test("a missing lockfile blocks", () => {
    expect(blockingKinds()).toEqual(["missing"]);
  });

  test("an old lockfile format blocks", () => {
    const old = lockText(MANIFEST, 2);
    expect(blockingKinds(old)).toEqual(["format"]);
  });

  test("a lockfile with no root entry blocks", () => {
    expect(blockingKinds('{"lockfileVersion":3}')).toEqual(["format"]);
  });

  test("a dependency added or dropped since the lockfile blocks", () => {
    const locked = { dependencies: { "@jxsuite/parser": "^5.3.0", "left-pad": "^1.0.0" } };
    const problems = blocking(problemsFor(lockText(locked)));
    expect(problems.map((p) => p.message)).toEqual([
      "dependencies locked but not declared: left-pad",
      "devDependencies not locked: @jxsuite/compiler",
    ]);
  });

  test("a released range the lockfile trails is reported, not blocking", () => {
    const locked = {
      dependencies: { "@jxsuite/parser": "^5.2.0" },
      devDependencies: { "@jxsuite/compiler": "^11.2.1" },
    };
    const problems = problemsFor(lockText(locked));
    expect(kinds(problems)).toEqual(["drift"]);
    expect(blocking(problems)).toEqual([]);
  });
});

describe("localSpecs", () => {
  test("names the specs no registry resolves", () => {
    expect(
      localSpecs({
        dependencies: { a: "workspace:^", b: "^1.0.0" },
        devDependencies: { c: "file:../c" },
      }),
    ).toEqual(["a@workspace:^", "c@file:../c"]);
  });
});

describe("reading a starter root", () => {
  test("finds the starters with a manifest and reads both files", () => {
    const root = mkdtempSync(join(tmpdir(), "jx-starter-lock-"));
    try {
      const starter = join(root, STARTERS_DIR, "demo");
      mkdirSync(starter, { recursive: true });
      mkdirSync(join(root, STARTERS_DIR, "no-manifest"));
      writeFileSync(join(starter, "package.json"), JSON.stringify(MANIFEST));
      expect(starterRoots(root)).toEqual([starter]);
      expect(readLockfile(starter)).toBeUndefined();
      writeFileSync(join(starter, LOCKFILE), lockText(MANIFEST));
      expect(compareLockfile(readManifest(starter), readLockfile(starter))).toEqual([]);
      expect(starterRoots(join(root, "nowhere"))).toEqual([]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("the live tree", () => {
  test("every published starter ships a lockfile for its dependencies", () => {
    const roots = starterRoots();
    expect(roots.length).toBeGreaterThan(0);
    for (const starter of roots) {
      const manifest = readManifest(starter);
      if (localSpecs(manifest).length > 0) {
        continue;
      }
      const problems = blocking(compareLockfile(manifest, readLockfile(starter)));
      expect({ starter, problems }).toEqual({ starter, problems: [] });
    }
  });
});
