import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PREVIEW_BUNDLES,
  PREVIEW_BUNDLES_DIR,
  buildPreviewBundle,
  loadPreviewBundle,
} from "../src/preview-bundles.ts";

const scratch = mkdtempSync(join(tmpdir(), "jx-preview-bundles-"));
afterAll(() => rmSync(scratch, { force: true, recursive: true }));

describe("the live preview's browser modules", () => {
  test("a staged copy beside a bundled host is read before anything is resolved", async () => {
    // What a desktop backend has, and the only thing it has: the packages resolve from nowhere.
    const staged = join(scratch, PREVIEW_BUNDLES_DIR);
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, PREVIEW_BUNDLES.runtime.file), "export const staged = 'runtime';");
    writeFileSync(join(staged, PREVIEW_BUNDLES.eraser.file), "export const staged = 'eraser';");
    expect(await loadPreviewBundle("runtime", staged)).toBe("export const staged = 'runtime';");
    expect(await loadPreviewBundle("eraser", staged)).toBe("export const staged = 'eraser';");
  });

  test("with nothing staged, the runtime still answers from its package", async () => {
    const code = await loadPreviewBundle("runtime", join(scratch, "nothing-here"));
    expect(code).toContain("Jx");
    expect(code.length).toBeGreaterThan(1000);
  });

  test("with nothing staged, the eraser is built from its package's source", async () => {
    const code = await loadPreviewBundle("eraser", join(scratch, "nothing-here"));
    expect(code).toContain("eraseBody");
  }, 60_000);

  test("a staging host builds the runtime the page shell imports from", async () => {
    // The shell imports `setBodyEraserLoader`; a runtime without it is the same blank page.
    const code = await buildPreviewBundle("runtime");
    expect(code).toContain("setBodyEraserLoader");
    expect(code).not.toMatch(/from\s*["']@jxsuite\//u);
  }, 60_000);

  test("a package that does not resolve is an error, not an empty module", async () => {
    // From a directory with no node_modules, which is where a desktop bundle sits.
    const failed = await buildPreviewBundle("runtime", join(scratch, "index.js")).then(
      () => false,
      () => true,
    );
    expect(failed).toBe(true);
  });

  test("with nothing staged, the runtime's own published dist is read rather than rebuilt", async () => {
    // An npm install of @jxsuite/runtime ships its dist; this checkout's may or may not be built.
    const install = join(scratch, "install");
    const pkg = join(install, "node_modules", "@jxsuite", "runtime");
    mkdirSync(join(pkg, "dist"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@jxsuite/runtime" }));
    writeFileSync(join(pkg, "dist", "runtime.js"), "export const published = true;");
    const code = await loadPreviewBundle(
      "runtime",
      join(scratch, "nothing-here"),
      join(install, "index.js"),
    );
    expect(code).toBe("export const published = true;");
  });

  test("a bundled host with nothing staged is the 500 a blank page came from, not a silent fallback", async () => {
    // Nothing staged and no package to resolve: neither the published dist nor a build can answer.
    const nowhere = join(scratch, "bundle", "index.js");
    const failed = await loadPreviewBundle("runtime", join(scratch, "nothing-here"), nowhere).then(
      () => false,
      () => true,
    );
    expect(failed).toBe(true);
  });
});
