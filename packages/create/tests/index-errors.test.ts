/** Runs the CLI as a process: what it prints, and its exit code, when it cannot go ahead. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ENTRY = resolve(import.meta.dir, "../index.ts");
let root = "";

function create(...args: string[]) {
  const run = Bun.spawnSync(["bun", ENTRY, ...args], { cwd: root, stdin: "ignore" });
  return { code: run.exitCode, err: run.stderr.toString(), out: run.stdout.toString() };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "jx-create-errors-"));
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("create-jxsuite", () => {
  test("--help prints the usage and succeeds", () => {
    const run = create("--help");
    expect(run.code).toBe(0);
    expect(run.out).toContain("Usage: bun create @jxsuite");
  });

  test("a misspelled option creates nothing", () => {
    const run = create("--yess", "a", "--yes");
    expect(run.code).toBe(1);
    expect(run.err).toContain("Unknown option: --yess");
    expect(existsSync(join(root, "a"))).toBe(false);
    expect(existsSync(join(root, "--yess"))).toBe(false);
  });

  test("a folder with files in it, or a file, is refused in words", () => {
    mkdirSync(join(root, "full"));
    writeFileSync(join(root, "full/keep.txt"), "mine");
    writeFileSync(join(root, "plain"), "");
    for (const dest of ["full", "plain"]) {
      const run = create(dest, "--yes");
      expect(run.code).toBe(1);
      expect(run.err).toContain("not an empty folder");
      expect(run.err).not.toContain("    at ");
    }
    expect(readFileSync(join(root, "full/keep.txt"), "utf8")).toBe("mine");
  });

  test("a folder name with a space is quoted in the next steps", () => {
    const run = create("my site", "--yes");
    expect(run.code).toBe(0);
    expect(run.out).toContain("cd 'my site'");
  });
});
