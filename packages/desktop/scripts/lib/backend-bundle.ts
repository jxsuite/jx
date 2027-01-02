/**
 * What the packaged application's backend is made of, and the one function that makes it.
 *
 * The backend (`src/backend/main.ts`) is one ESM bundle, `index.js`, that inlines the JavaScript
 * graph of `@jxsuite/server`, `/create`, `/compiler` and the rest, and runs on the Node inside
 * Electron as a utility process (specs/desktop.md §7.1, §9.7). It is built for `target: "node"`
 * with the default export conditions, so every runtime seam (`#serve`, `#bundler-backend`) resolves
 * to its Node side and the bundle holds no Bun code; `tests/backend-bundle.test.ts` fails the
 * moment it does. `stage-app.ts` (the installers), `run-electron-app.ts` (a checkout) and
 * `package.nix` all call {@link bundleBackend}, so there is one bundle, not three. Four facts about
 * it are easy to get wrong, so they are written down once, here:
 *
 * - Some modules cannot be inlined and are not needed: the prettier plugins are optional formats
 *   the code service reaches by `import()` and answers "not installed" for when they are absent.
 *   They stay external and unstaged.
 * - Inlined modules that read their own data files do it relative to `import.meta.dirname`, which
 *   in a bundle is the directory of `index.js`. The directories they read are copied beside it at
 *   exactly the names in {@link BACKEND_DATA}. The live preview's browser modules (the runtime a
 *   previewed page imports, and the body eraser) are found the same way, but they are built rather
 *   than copied: {@link stagePreviewBundles} bundles them from source into `@jxsuite/server`'s
 *   `PREVIEW_BUNDLES_DIR`. Without them every page Open in Browser showed was blank, because the
 *   page's script imports the runtime and the bundle had none to serve.
 * - Some packages find files of their own by path at run time, which no bundler can follow:
 *   `esbuild` loads a platform binary from a sibling package, and Arborist resolves its own helpers
 *   (`node-gyp`'s path, `@npmcli/run-script`). They stay external ({@link BACKEND_NATIVES}) and are
 *   staged as REAL files: a `node_modules` beside the bundle, closed under their installed
 *   dependencies, so the binary that ships is the one this host installed. The release lanes build
 *   on native runners for exactly that reason.
 * - A few modules are resolved BY NAME at run time, from the backend's own directory, because what
 *   they find is files to serve rather than code to run: the compiler asks whether `lit-html` and
 *   `@vue/reactivity` resolve so it can copy them into a built site's `/assets`, and falls back to
 *   a third-party CDN (which a `default-src 'self'` policy blocks) when they do not. They are
 *   staged the same way ({@link BACKEND_MODULES}).
 *
 * `scripts/smoke-backend.ts` starts the staged result under Node and proves each of these paths
 * works, because a source tree that passes its tests says nothing about a bundle.
 *
 * A fifth kind of thing is staged for the code services (specs/desktop.md §5.3): native addons. The
 * formatter's binding is loaded in-process by `oxfmt`, whose loader tries `./oxfmt.<triple>.node`
 * beside its own module first, which in a bundle is the directory of `index.js`. The linter is a
 * CLI script run as a child of the backend's own runtime, over a binding it finds in its own
 * `dist/`. They are per platform and architecture ({@link BACKEND_CODE_TOOLS} is a function of the
 * target), they are neither data nor {@link BACKEND_MODULES}, and they sit beside the bundle and
 * not under a `node_modules`, so no resolver can mistake them for a dependency and fetch another
 * copy.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  buildPreviewBundle,
  PREVIEW_BUNDLES,
  PREVIEW_BUNDLES_DIR,
} from "@jxsuite/server/preview-bundles";
import type { PreviewBundleName } from "@jxsuite/server/preview-bundles";

/** Modules the backend bundle leaves out and nothing stages. */
export const BACKEND_EXTERNALS = [
  "@prettier/plugin-oxc",
  "@prettier/plugin-hermes",
  "@prettier/plugin-pug",
  "prettier-plugin-astro",
  "prettier-plugin-svelte",
  "prettier-plugin-marko",
  "@zackad/prettier-plugin-twig",
  "@shopify/prettier-plugin-liquid",
] as const;

/**
 * Optional formatter dependencies the bundle cannot leave external, because the bundler hoists
 * their `import` to the top of `index.js` where Node would resolve it at start-up and fail. They
 * are replaced by a module that exports each named function and throws when called, which is what
 * an uninstalled optional plugin does to the one language that would use it (here `.astro`, which
 * the code services never format).
 */
export const BACKEND_STUBS: ReadonlyMap<string, readonly string[]> = new Map([
  ["@astrojs/compiler-rs", ["parse"]],
]);

/** The bundler plugin that serves {@link BACKEND_STUBS}. */
export const stubPlugin: Bun.BunPlugin = {
  name: "backend-stubs",
  setup(build) {
    build.onResolve({ filter: /^@astrojs\/compiler-rs$/ }, (args) => ({
      namespace: "backend-stub",
      path: args.path,
    }));
    build.onLoad({ filter: /.*/, namespace: "backend-stub" }, (args) => ({
      contents: (BACKEND_STUBS.get(args.path) ?? [])
        .map(
          (name) =>
            `export function ${name}() { throw new Error("${args.path} is not part of the backend"); }`,
        )
        .join("\n"),
      loader: "js",
    }));
  },
};

/**
 * Packages left out of the bundle because they load files of their own by path, staged as real
 * files with their dependency closure.
 */
export const BACKEND_NATIVES = ["esbuild", "@npmcli/arborist"] as const;

/**
 * Where a checkout builds the compiler's native addon (`bun run build:addon`). The loader is
 * inlined into the bundle and looks for the addon in the bundle's own directory, so the file is
 * staged there under the name it was built with (`jx-compiler.<triple>.node`). It is one
 * self-contained file with no dependency closure, which is why it is not a {@link BACKEND_NATIVES}
 * entry.
 */
export const ADDON_DIR = resolve(import.meta.dirname, "../../../compiler-binding");

/** The addon files a directory holds, by name. */
export function addonFiles(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir).filter((name) => /^jx-compiler\..+\.node$/.test(name))
    : [];
}

/**
 * Copy this host's build of the compiler addon beside the bundle.
 *
 * @param outdir - The directory the bundle is in.
 * @param from - The directory the addon was built into.
 * @throws {Error} When no addon has been built, because a backend staged without one starts and
 *   then fails the first build that has an image in it.
 */
export function stageAddon(outdir: string, from = ADDON_DIR): string[] {
  const files = addonFiles(from);
  if (files.length === 0) {
    throw new Error(
      `No compiler addon in ${from}; run \`bun run build:addon\` (needs Rust) before staging.`,
    );
  }
  for (const name of files) {
    cpSync(join(from, name), join(outdir, name));
  }
  return files;
}

/**
 * Static data `@jxsuite/create` and `@jxsuite/starters` read relative to their own location: each
 * is a file or directory staged beside the backend bundle, `from` relative to `packages/desktop`
 * and `to` relative to the directory `index.js` is in.
 */
export const BACKEND_DATA: readonly { from: string; to: string }[] = [
  { from: "../create/template", to: "template" },
  { from: "../create/templates", to: "templates" },
  { from: "../starters/registry.json", to: "registry.json" },
  { from: "../starters/sites", to: "sites" },
  { from: "../catalog/catalog.json", to: "catalog.json" },
  // The core schemas are resolved by name from the bundle's own directory when a project's entry
  // Schemas are composed (`@jxsuite/compiler/schema-command`). Only the data: the package's code is
  // Inlined in the bundle, so its dependencies are not staged.
  ...[
    "package.json",
    "schema.json",
    "project-schema.json",
    "class-schema.json",
    "extension-manifest.schema.json",
    "schemas",
  ].map((name) => ({ from: `../schema/${name}`, to: `node_modules/@jxsuite/schema/${name}` })),
];

/** Packages staged as `node_modules/<name>` beside the bundle, for the by-name resolution above. */
export const BACKEND_MODULES = ["@vue/reactivity", "@vue/shared", "lit-html"] as const;

/**
 * The napi-rs name of a platform and architecture: `linux-x64-gnu`, `darwin-arm64`,
 * `win32-x64-msvc`.
 */
export function napiTriple(platform: string, arch: string): string {
  switch (platform) {
    case "darwin": {
      return `darwin-${arch}`;
    }
    case "linux": {
      return `linux-${arch}-gnu`;
    }
    case "win32": {
      return `win32-${arch}-msvc`;
    }
    default: {
      return `${platform}-${arch}`;
    }
  }
}

/**
 * What the code services need beside the bundle for one target: the formatter's native binding, and
 * the linter's CLI with its own. `from` is relative to `packages/desktop` and `to` to the directory
 * `index.js` is in. This is the one list: `stageCodeTools` copies it and the smoke test proves what
 * was copied loads.
 *
 * @param triple - The target's {@link napiTriple}, this host's unless a test says so.
 */
export function BACKEND_CODE_TOOLS(
  triple = napiTriple(process.platform, process.arch),
): readonly { from: string; to: string }[] {
  return [
    {
      from: `../../node_modules/@oxfmt/binding-${triple}/oxfmt.${triple}.node`,
      to: `oxfmt.${triple}.node`,
    },
    { from: "../../node_modules/oxlint/package.json", to: "oxlint/package.json" },
    { from: "../../node_modules/oxlint/bin/oxlint", to: "oxlint/bin/oxlint" },
    { from: "../../node_modules/oxlint/dist", to: "oxlint/dist" },
    {
      from: `../../node_modules/@oxlint/binding-${triple}/oxlint.${triple}.node`,
      to: `oxlint/dist/oxlint.${triple}.node`,
    },
  ];
}

const desktopDir = resolve(import.meta.dirname, "../..");

/**
 * Copy the code services' tools beside the bundle.
 *
 * @param outdir - The directory the bundle is in.
 * @param tools - The rows to copy, this host's by default.
 * @throws {Error} Naming the source that is not installed, because a backend staged without one
 *   starts and then formats and lints nothing.
 */
export function stageCodeTools(outdir: string, tools = BACKEND_CODE_TOOLS()): void {
  for (const { from, to } of tools) {
    const source = resolve(desktopDir, from);
    if (!existsSync(source)) {
      throw new Error(
        `${from} is not installed; run \`bun install\` on the platform being staged (it holds this host's binding only).`,
      );
    }
    mkdirSync(dirname(join(outdir, to)), { recursive: true });
    cpSync(source, join(outdir, to), { recursive: true });
  }
}
/** The workspace install every package is hoisted into. */
export const WORKSPACE_MODULES = resolve(desktopDir, "../../node_modules");

/** The members of an installed `package.json` the closure reads. */
interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** Read an installed package's manifest. */
function manifestOf(dir: string): Manifest {
  // SAFETY: an installed package's own manifest; both members are maps of name to range.
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
}

/**
 * The directory `name` resolves to from `fromDir`, walking up through `node_modules` the way Node
 * does, but never above `root`; null when it is not installed (an optional dependency for another
 * platform).
 */
function resolvePackageDir(name: string, fromDir: string, root: string): string | null {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
    if (dir === root || dirname(dir) === dir) {
      return null;
    }
    dir = dirname(dir);
  }
}

/**
 * The top-level package names to stage so `names` and everything they load at run time resolve from
 * a `node_modules` beside the bundle: each name, then its installed `dependencies` and
 * `optionalDependencies`, recursively. A dependency installed nested under its dependent travels
 * with that package's directory, but its own dependencies are still followed.
 *
 * @param names - The packages the bundle reaches.
 * @param modules - The install they are resolved from (the workspace's hoisted `node_modules`).
 * @throws {Error} When one of `names` is not installed.
 */
export function moduleClosure(names: readonly string[], modules = WORKSPACE_MODULES): string[] {
  const root = dirname(modules);
  const staged = new Set<string>();
  const seen = new Set<string>();
  const queue: { dir: string; top: string | null }[] = [];
  for (const name of names) {
    const dir = resolvePackageDir(name, root, root);
    if (!dir) {
      throw new Error(`${name} is not installed; run \`bun install\` before staging.`);
    }
    queue.push({ dir, top: name });
  }
  for (let item = queue.shift(); item; item = queue.shift()) {
    const real = realpathSync(item.dir);
    if (seen.has(real)) {
      continue;
    }
    seen.add(real);
    if (item.top !== null) {
      staged.add(item.top);
    }
    const { dependencies = {}, optionalDependencies = {} } = manifestOf(item.dir);
    for (const dep of new Set([
      ...Object.keys(dependencies),
      ...Object.keys(optionalDependencies),
    ])) {
      const dir = resolvePackageDir(dep, item.dir, root);
      if (dir) {
        // Hoisted to the root is a package of its own to stage; nested travels with its parent.
        queue.push({ dir, top: dir === join(modules, dep) ? dep : null });
      }
    }
  }
  return [...staged].toSorted();
}

/** What {@link bundleBackend} produced. */
export interface BackendBundle {
  /** The bundle, `<outdir>/index.js`. */
  entry: string;
  /** Every source file the bundle inlined, absolute, from the bundler's metafile. */
  inputs: string[];
  /** The bundle's text. */
  code: string;
}

/**
 * Copy `names` and their installed dependency closure into `outdir/node_modules`, as real files, so
 * the bundle resolves them from its own directory once the workspace is gone.
 *
 * @param outdir - The directory the bundle is in.
 * @param names - The packages to stage.
 */
export function stageModuleClosure(outdir: string, names: readonly string[]): void {
  for (const name of moduleClosure(names)) {
    const target = join(outdir, "node_modules", name);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(WORKSPACE_MODULES, name), target, { dereference: true, recursive: true });
  }
}

/**
 * Build the live preview's browser modules into `<outdir>/<PREVIEW_BUNDLES_DIR>`, where the live
 * preview inlined into the bundle reads them first. Built from this checkout's source, never copied
 * from a package's `dist`, which a checkout may hold from an older build.
 */
export async function stagePreviewBundles(outdir: string): Promise<void> {
  const dir = join(outdir, PREVIEW_BUNDLES_DIR);
  mkdirSync(dir, { recursive: true });
  for (const [name, { file }] of Object.entries(PREVIEW_BUNDLES)) {
    // SAFETY: `name` is a key of PREVIEW_BUNDLES, read from it on the line above.
    writeFileSync(join(dir, file), await buildPreviewBundle(name as PreviewBundleName));
  }
}

/**
 * Bundle the backend into `outdir`: `index.js`, the `package.json` that makes Node read it as ESM,
 * the data its inlined modules read, the live preview's browser modules, and the compiler's native
 * addon. With `stageModules`, also the `node_modules` of {@link BACKEND_NATIVES} and
 * {@link BACKEND_MODULES} with their closure, and the {@link BACKEND_CODE_TOOLS}, which is what an
 * installer ships; a caller whose bundle sits inside an install that already resolves them (the Nix
 * package) passes false.
 *
 * @throws {AggregateError} With the bundler's diagnostics when bundling fails.
 */
export async function bundleBackend(
  outdir: string,
  options: { stageModules: boolean },
): Promise<BackendBundle> {
  const result = await Bun.build({
    entrypoints: [join(desktopDir, "src/backend/main.ts")],
    external: [...BACKEND_EXTERNALS, ...BACKEND_NATIVES],
    format: "esm",
    metafile: true,
    naming: "index.js",
    outdir,
    plugins: [stubPlugin],
    target: "node",
  });
  const output = result.outputs.at(0);
  if (!result.success || output === undefined) {
    throw new AggregateError(result.logs, "Bundling the backend failed.");
  }
  writeFileSync(join(outdir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  for (const { from, to } of BACKEND_DATA) {
    cpSync(join(desktopDir, from), join(outdir, to), { recursive: true });
  }
  await stagePreviewBundles(outdir);
  stageAddon(outdir);
  if (options.stageModules) {
    stageCodeTools(outdir);
    stageModuleClosure(outdir, [...BACKEND_NATIVES, ...BACKEND_MODULES]);
  }
  const inputs = Object.keys(result.metafile?.inputs ?? {}).map((input) => resolve(input));
  return { code: await output.text(), entry: join(outdir, "index.js"), inputs };
}
