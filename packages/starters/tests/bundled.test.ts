/**
 * The published create CLI bundles this module into its own `dist/`, where neither the registry nor
 * the sites sit beside it, so it has to find them through the installed package.
 */
import { expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import { resolve } from "node:path";

void mock.module("node:fs", () => ({ ...fs, existsSync: () => false }));

const { SITES_DIR, listStarters } = await import("../index");

test("finds the registry and the sites through the package when they are not beside the module", () => {
  expect(SITES_DIR).toBe(resolve(import.meta.dir, "../sites"));
  expect(listStarters().map((starter) => starter.id)).toContain("blog");
});
