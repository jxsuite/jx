/**
 * Runs the CLI the way a user gets it: the published files, installed under `node_modules`, started
 * by Node. The bin once named `index.ts`, and Node refuses to strip types there, so `npm create @jxsuite`
 * and `bun create @jxsuite` both crashed for everyone with Node on their PATH while every
 * in-process test passed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import manifest from "../package.json";
import startersManifest from "../../starters/package.json";

const CREATE = resolve(import.meta.dir, "..");
const STARTERS = resolve(CREATE, "../starters");

let root = "";

/** Lay a package out as npm would: its manifest and what `files` ships, and nothing else. */
function install(from: string, name: string, files: readonly string[]) {
  const to = join(root, "node_modules", name);
  mkdirSync(to, { recursive: true });
  for (const file of ["package.json", ...files]) {
    cpSync(join(from, file), join(to, file), {
      filter: (path) => !path.includes("node_modules"),
      recursive: true,
    });
  }
}

function create(...args: string[]) {
  const bin = join(root, "node_modules", manifest.name, manifest.bin["create-jxsuite"]);
  const run = Bun.spawnSync(["node", bin, ...args], {
    cwd: root,
    stdin: "ignore",
  });
  return { code: run.exitCode, err: run.stderr.toString(), out: run.stdout.toString() };
}

beforeAll(() => {
  const build = Bun.spawnSync(["bun", "run", "prepare"], { cwd: CREATE });
  expect(build.exitCode).toBe(0);
  root = mkdtempSync(join(tmpdir(), "jx-create-bin-"));
  install(CREATE, manifest.name, manifest.files);
  install(
    STARTERS,
    startersManifest.name,
    startersManifest.files.map((file) => (file === "sites/" ? "sites/blog" : file)),
  );
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("the published create-jxsuite bin, under Node", () => {
  test("scaffolds the blank template with --yes", () => {
    const run = create("blank-site", "--yes");
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain("bun install\n  bun run dev");
    expect(readFileSync(join(root, "blank-site/project.jxn"), "utf8")).toContain("blank-site");
    expect(existsSync(join(root, "blank-site/layouts/base.jxn"))).toBe(true);
  });

  test("clones a starter from the installed starters package", () => {
    const run = create("blog-site", "--template", "blog", "--yes");
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(existsSync(join(root, "blog-site/content"))).toBe(true);
  });

  test("fails, and says why, when it cannot ask and was not told --yes", () => {
    const run = create("silent-site");
    expect(run.code).toBe(1);
    expect(run.err).toContain("--yes");
    expect(existsSync(join(root, "silent-site"))).toBe(false);
  });
});
