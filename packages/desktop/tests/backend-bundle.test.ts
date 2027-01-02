import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ADDON_DIR,
  addonFiles,
  BACKEND_CODE_TOOLS,
  BACKEND_DATA,
  BACKEND_MODULES,
  BACKEND_NATIVES,
  bundleBackend,
  moduleClosure,
  napiTriple,
  stageAddon,
  stageCodeTools,
  stageModuleClosure,
  stagePreviewBundles,
  WORKSPACE_MODULES,
} from "../scripts/lib/backend-bundle";
import type { BackendBundle } from "../scripts/lib/backend-bundle";
import { PREVIEW_BUNDLES, PREVIEW_BUNDLES_DIR } from "@jxsuite/server/preview-bundles";

const DESKTOP = resolve(import.meta.dir, "..");

describe("the backend bundle", () => {
  test("package.nix's install check resolves the same native packages", () => {
    const nix = readFileSync(resolve(DESKTOP, "package.nix"), "utf8");
    const block = /backendNatives = \[([^\]]*)\]/.exec(nix)?.[1] ?? "";
    const listed = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(listed.toSorted()).toEqual([...BACKEND_NATIVES].toSorted());
  });

  test("every data file or directory the inlined modules read exists in the checkout", () => {
    expect(BACKEND_DATA.filter(({ from }) => !existsSync(resolve(DESKTOP, from)))).toEqual([]);
  });

  /* A package missing from the staged node_modules is a site that quietly loads its runtime from a
     CDN, or a native module that throws on first use. The closure must reach each staged package
     and what each loads at run time. */
  test("the staged closure holds every listed package and what each depends on", () => {
    const closure = new Set(moduleClosure([...BACKEND_NATIVES, ...BACKEND_MODULES]));
    for (const name of [...BACKEND_NATIVES, ...BACKEND_MODULES]) {
      expect(closure.has(name)).toBe(true);
    }
    for (const name of closure) {
      // SAFETY: an installed package's own manifest, whose `dependencies` is a string map.
      const { dependencies = {} } = JSON.parse(
        readFileSync(join(WORKSPACE_MODULES, name, "package.json"), "utf8"),
      ) as { dependencies?: Record<string, string> };
      const missing = Object.keys(dependencies).filter(
        (dep) =>
          !closure.has(dep) && !existsSync(join(WORKSPACE_MODULES, name, "node_modules", dep)),
      );
      expect({ missing, name }).toEqual({ missing: [], name });
    }
    // The platform binary of esbuild comes with it (an optional dependency, this host's).
    expect([...closure].some((name) => name.startsWith("@esbuild/"))).toBe(true);
    // Sharp is gone: images are encoded by the compiler's own addon, staged as one file.
    expect([...closure].some((name) => name === "sharp" || name.startsWith("@img/"))).toBe(false);
  });

  test("a package that is not installed cannot be staged", () => {
    expect(() => moduleClosure(["no-such-package-jx"])).toThrow("is not installed");
  });
});

/*
 * The Mac App Store's automated review rejected 6.1.0 for the system ICU symbols JavaScriptCore
 * imports, and only removing Bun from the package fixes that (specs/desktop.md §7.1). The backend
 * now runs on Electron's Node, so the bundle must hold no Bun code at all, wherever it came from:
 * this bundles exactly as staging does and fails naming each source file that put a Bun call in.
 */
describe("the live preview's browser modules", () => {
  /* A previewed page imports the runtime from its preview origin, and the bundle resolves no
     package to build one from: without these beside it, every page Open in Browser opened was blank. */
  test("are built from this checkout's source into the directory the live preview reads", async () => {
    const outdir = mkdtempSync(join(tmpdir(), "jx-preview-bundles-"));
    try {
      await stagePreviewBundles(outdir);
      const dir = join(outdir, PREVIEW_BUNDLES_DIR);
      const runtime = readFileSync(join(dir, PREVIEW_BUNDLES.runtime.file), "utf8");
      // What the page shell imports, so a runtime built from an older dist would fail here.
      expect(runtime).toContain("setBodyEraserLoader");
      expect(runtime).not.toMatch(/from\s*["']@jxsuite\//u);
      expect(readFileSync(join(dir, PREVIEW_BUNDLES.eraser.file), "utf8")).toContain("eraseBody");
    } finally {
      rmSync(outdir, { force: true, recursive: true });
    }
  }, 120_000);
});

describe("the backend bundle is a Node program", () => {
  let outdir: string;
  let bundle: BackendBundle;

  beforeAll(async () => {
    outdir = mkdtempSync(join(tmpdir(), "jx-backend-bundle-"));
    bundle = await bundleBackend(outdir, { stageModules: false });
  }, 120_000);

  afterAll(() => rmSync(outdir, { force: true, recursive: true }));

  test("contains no Bun API and imports nothing from bun", () => {
    const bunUse =
      /\bBun\.[A-Za-z]+|from\s*["']bun(?::[a-z]+)?["']|require\(["']bun(?::[a-z]+)?["']\)/;
    const offenders = bundle.inputs.filter((input) => {
      if (input.includes("node_modules") || !existsSync(input)) {
        return false;
      }
      // Comments mention Bun freely; only code counts.
      const code = readFileSync(input, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join("\n");
      return bunUse.test(code);
    });
    expect(offenders).toEqual([]);
    expect(bunUse.test(bundle.code)).toBe(false);
  });

  test("is ESM, with the package.json that makes Node read it so and its data beside it", () => {
    const manifest = readFileSync(join(outdir, "package.json"), "utf8");
    expect(JSON.parse(manifest)).toEqual({ type: "module" });
    for (const { to } of BACKEND_DATA) {
      expect(existsSync(join(outdir, to))).toBe(true);
    }
    for (const { file } of Object.values(PREVIEW_BUNDLES)) {
      expect(existsSync(join(outdir, PREVIEW_BUNDLES_DIR, file))).toBe(true);
    }
  });

  test("leaves the native packages to the staged node_modules", () => {
    for (const name of BACKEND_NATIVES) {
      expect(bundle.code.includes(`"${name}"`) || bundle.code.includes(`'${name}'`)).toBe(true);
    }
  });
});

describe("staging and failure", () => {
  test("the core schemas resolve from the bundle's own directory", async () => {
    const outdir = mkdtempSync(join(tmpdir(), "jx-backend-schema-"));
    try {
      const { entry } = await bundleBackend(outdir, { stageModules: false });
      const require = createRequire(entry);
      for (const file of [
        "schema.json",
        "schemas/project.core.schema.json",
        "schemas/project.fields.schema.json",
        "schemas/document.paths.schema.json",
      ]) {
        expect(require.resolve(`@jxsuite/schema/${file}`)).toBe(
          join(realpathSync(outdir), "node_modules/@jxsuite/schema", file),
        );
      }
    } finally {
      rmSync(outdir, { force: true, recursive: true });
    }
  }, 120_000);

  test("a staged package arrives with its dependency closure, as real files", () => {
    const outdir = mkdtempSync(join(tmpdir(), "jx-backend-stage-"));
    try {
      stageModuleClosure(outdir, ["@vue/reactivity"]);
      for (const name of moduleClosure(["@vue/reactivity"])) {
        expect(existsSync(join(outdir, "node_modules", name, "package.json"))).toBe(true);
      }
      expect(existsSync(join(outdir, "node_modules", "@vue/shared", "package.json"))).toBe(true);
    } finally {
      rmSync(outdir, { force: true, recursive: true });
    }
  });

  test("the compiler addon is copied beside the bundle under the name it was built with", () => {
    const from = mkdtempSync(join(tmpdir(), "jx-addon-from-"));
    const outdir = mkdtempSync(join(tmpdir(), "jx-addon-to-"));
    try {
      writeFileSync(join(from, "jx-compiler.linux-x64-gnu.node"), "addon");
      writeFileSync(join(from, "package.json"), "{}");
      expect(stageAddon(outdir, from)).toEqual(["jx-compiler.linux-x64-gnu.node"]);
      expect(addonFiles(outdir)).toEqual(["jx-compiler.linux-x64-gnu.node"]);
      expect(existsSync(join(outdir, "package.json"))).toBe(false);
    } finally {
      rmSync(from, { force: true, recursive: true });
      rmSync(outdir, { force: true, recursive: true });
    }
  });

  test("staging refuses to go on without an addon, and says how to build one", () => {
    const empty = mkdtempSync(join(tmpdir(), "jx-addon-none-"));
    try {
      expect(() => stageAddon(empty, empty)).toThrow("bun run build:addon");
      expect(addonFiles(join(empty, "absent"))).toEqual([]);
    } finally {
      rmSync(empty, { force: true, recursive: true });
    }
  });

  test("the real bundle carries this checkout's addon", () => {
    expect(addonFiles(ADDON_DIR).length).toBeGreaterThan(0);
  });

  test("bundling with stageModules stages the code tools and the module closure beside it", async () => {
    const outdir = mkdtempSync(join(tmpdir(), "jx-backend-staged-"));
    try {
      await bundleBackend(outdir, { stageModules: true });
      for (const { to } of BACKEND_CODE_TOOLS()) {
        expect(existsSync(join(outdir, to))).toBe(true);
      }
      for (const name of [...BACKEND_NATIVES, ...BACKEND_MODULES]) {
        expect(existsSync(join(outdir, "node_modules", name, "package.json"))).toBe(true);
      }
    } finally {
      rmSync(outdir, { force: true, recursive: true });
    }
  }, 120_000);

  test("a failed build is an error carrying the bundler's messages", async () => {
    const build = spyOn(Bun, "build").mockResolvedValueOnce({
      logs: [],
      outputs: [],
      success: false,
    });
    try {
      // oxlint-disable-next-line typescript/await-thenable -- rejects.toThrow resolves a Promise at runtime.
      await expect(bundleBackend(tmpdir(), { stageModules: false })).rejects.toThrow(
        "Bundling the backend failed.",
      );
    } finally {
      build.mockRestore();
    }
  });
});

describe("the code services' tools", () => {
  test("a triple is napi-rs's name for the target", () => {
    expect(napiTriple("darwin", "arm64")).toBe("darwin-arm64");
    expect(napiTriple("linux", "x64")).toBe("linux-x64-gnu");
    expect(napiTriple("linux", "arm64")).toBe("linux-arm64-gnu");
    expect(napiTriple("win32", "x64")).toBe("win32-x64-msvc");
    expect(napiTriple("freebsd", "x64")).toBe("freebsd-x64");
  });

  test("the staged paths are the ones each tool's loader probes first", () => {
    expect(BACKEND_CODE_TOOLS("linux-x64-gnu")).toEqual([
      {
        from: "../../node_modules/@oxfmt/binding-linux-x64-gnu/oxfmt.linux-x64-gnu.node",
        to: "oxfmt.linux-x64-gnu.node",
      },
      { from: "../../node_modules/oxlint/package.json", to: "oxlint/package.json" },
      { from: "../../node_modules/oxlint/bin/oxlint", to: "oxlint/bin/oxlint" },
      { from: "../../node_modules/oxlint/dist", to: "oxlint/dist" },
      {
        from: "../../node_modules/@oxlint/binding-linux-x64-gnu/oxlint.linux-x64-gnu.node",
        to: "oxlint/dist/oxlint.linux-x64-gnu.node",
      },
    ]);
  });

  test("no destination sits under node_modules", () => {
    expect(BACKEND_CODE_TOOLS().filter(({ to }) => to.includes("node_modules"))).toEqual([]);
  });

  test("every source for this host's triple exists on disk", () => {
    expect(BACKEND_CODE_TOOLS().filter(({ from }) => !existsSync(resolve(DESKTOP, from)))).toEqual(
      [],
    );
  });

  test("staging copies each row, and names a source that is not installed", () => {
    const outdir = mkdtempSync(join(tmpdir(), "jx-code-tools-"));
    try {
      stageCodeTools(outdir);
      for (const { to } of BACKEND_CODE_TOOLS()) {
        expect(existsSync(join(outdir, to))).toBe(true);
      }
      expect(() => stageCodeTools(outdir, BACKEND_CODE_TOOLS("plan9-mips"))).toThrow(
        "binding-plan9-mips",
      );
    } finally {
      rmSync(outdir, { force: true, recursive: true });
    }
  });
});
