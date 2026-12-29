import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectEnv, readDevVars } from "../src/site/project-env.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jx-project-env-"));
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

test("a project without .dev.vars has none", () => {
  expect(readDevVars(root)).toEqual({});
});

test(".dev.vars is KEY=VALUE lines, where the last one wins and anything else is passed over", () => {
  const lines = [
    "# a comment",
    "",
    "PLAIN = one=two ",
    'DOUBLE="with spaces"',
    "SINGLE='quoted'",
    "not a variable",
    "=no key",
    "TWICE=first",
    "TWICE=second",
  ];
  writeFileSync(join(root, ".dev.vars"), lines.join("\n"));
  expect(readDevVars(root)).toEqual({
    DOUBLE: "with spaces",
    PLAIN: "one=two",
    SINGLE: "quoted",
    TWICE: "second",
  });
});

test("the environment is the process's under the project's own, and names the root", () => {
  writeFileSync(join(root, ".dev.vars"), "PATH=from-the-project\nMINE=yes");
  const env = projectEnv(root);
  expect(env).toMatchObject({ JX_PROJECT_ROOT: root, MINE: "yes", PATH: "from-the-project" });
  expect(Object.keys(env)).toEqual(expect.arrayContaining(Object.keys(process.env)));
});
