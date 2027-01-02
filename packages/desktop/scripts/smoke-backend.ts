/**
 * Start the backend the way the application does and exercise the RPCs that reach files and modules
 * a bundle can lose.
 *
 * A bundle is a different program from the sources it was made from. Inlined modules find their own
 * data and their dependencies by path (`import.meta.dirname`, `createRequire`), and none of those
 * paths survive bundling by accident: a data file nobody staged, a native module with no
 * `node_modules` to resolve from. Unit tests run the sources and cannot see any of it, and the
 * first person to see it was whoever opened the packaged app. So this starts what was STAGED, on
 * Node, with the same messages the Electron main process sends, and asks it to do the things that
 * fail that way.
 *
 *     bun run smoke [--node <node>] [--electron <exe>|packaged] [--backend <index.js>]
 *                   [--studio <dir>] [--allow <rpc,rpc>]
 *
 * The defaults are the staged layout (`bun run stage`) under the `node` on `PATH`, which the
 * pull-request lane sets up at Electron's Node major. `--electron` runs it under an Electron binary
 * with `ELECTRON_RUN_AS_NODE=1` instead, and `--electron packaged` finds the one electron-builder
 * just wrote under `artifacts/`: that is what a release lane passes, so the Node that runs the
 * check is the one that ships. The channel is Node's IPC (`process.send`), not the utility
 * process's port, which is the one difference from the app and is covered by `backend/main.ts`'s
 * tests. `--allow` names RPCs whose failure is already known and tracked, so CI stays green on them
 * without going blind to the rest.
 */
// oxlint-disable deslop/no-unknown-parameters, deslop/no-unknown-returns, deslop/no-runtime-typeof -- This script IS the I/O boundary: it sends arbitrary RPC params to the packaged backend and judges whatever comes back, so each verifier takes `unknown` and narrows it on purpose.
// oxlint-disable unicorn/no-process-exit -- a CLI whose exit code is its interface
import { NEW_PROJECT_FILE_NAME } from "@jxsuite/schema/project-file";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { which } from "@jxsuite/schema/which";
import { dependencyClosure, readWorkspaces } from "../../../scripts/lib/workspaces.ts";
import { jxDependencies, packWorkspace, pinToTarballs } from "./lib/workspace-tarballs.ts";
import type { Manifest } from "./lib/workspace-tarballs.ts";

const desktopDir = resolve(import.meta.dir, "..");

/** The value of `--name <value>`, if given. */
function option(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

/**
 * The Electron executable electron-builder wrote under `artifacts/` for this host: the unpacked
 * Linux or Windows app, or the binary inside the macOS bundle.
 */
function packagedElectron(): string {
  const artifacts = join(desktopDir, "artifacts");
  const candidates: string[] = [];
  for (const entry of existsSync(artifacts) ? readdirSync(artifacts) : []) {
    const dir = join(artifacts, entry);
    candidates.push(
      join(dir, "jx-studio"),
      join(dir, "Jx Studio.exe"),
      join(dir, "Jx Studio.app", "Contents", "MacOS", "Jx Studio"),
    );
  }
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error(`No packaged Electron under ${artifacts}; run \`bun run package\` first.`);
  }
  return found;
}

const electronOption = option("electron");
const runtime =
  electronOption === undefined
    ? (option("node") ?? which("node"))
    : resolve(electronOption === "packaged" ? packagedElectron() : electronOption);
if (!runtime) {
  console.error("smoke: no `node` on PATH; pass --node <path> or --electron <path>.");
  process.exit(1);
}
/* With the packaged Electron, the backend and studio assets are the PACKAGED ones as well, not the
   staged tree they were copied from: electron-builder's copy is a step that can lose files (it
   dropped the backend's `node_modules` once), and only the packaged copy shows it. */
const resources =
  electronOption === "packaged"
    ? process.platform === "darwin"
      ? join(runtime, "..", "..", "Resources")
      : join(runtime, "..", "resources")
    : join(desktopDir, "build/resources");
const backend = resolve(option("backend") ?? join(resources, "backend/index.js"));
const studio = resolve(option("studio") ?? join(resources, "studio"));
const allowed = new Set((option("allow") ?? "").split(",").filter(Boolean));
const verbose = process.argv.includes("--verbose");

const scratch = mkdtempSync(join(tmpdir(), "jx-smoke-"));
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") {
    env[key] = value;
  }
}
env.JX_STUDIO_ASSETS = studio;
// The prompt's answers land in the store, and a smoke run's scratch folders do not belong in a real one.
env.XDG_CONFIG_HOME = join(scratch, "config");
if (electronOption !== undefined) {
  env.ELECTRON_RUN_AS_NODE = "1";
}
console.log(`smoke: ${backend} under ${runtime}`);

/** One message the backend sent, as far as this script reads it. */
interface Message {
  id?: number;
  partition?: string;
  requestId?: number;
  type?: string;
  url?: string;
}

const messages: Message[] = [];
const waiters: (() => void)[] = [];
const child = Bun.spawn([runtime, backend], {
  env,
  ipc: (message: Message) => {
    // Answered as the shell's dialog would be, over the same channel, so the prompt's path is run too.
    if (message.type === "confirm-trust") {
      child.send({ requestId: message.requestId, trusted: true, type: "trust-answer" });
      return;
    }
    messages.push(message);
    for (const wake of waiters.splice(0)) {
      wake();
    }
  },
  serialization: "json",
  stderr: "inherit",
  stdout: "inherit",
});

/** Wait for the first message of `type` the backend has not been waited on for. */
async function next(type: string, timeoutMs = 30_000): Promise<Message> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const index = messages.findIndex((message) => message.type === type);
    if (index !== -1) {
      return messages.splice(index, 1)[0] ?? {};
    }
    if (Date.now() > deadline) {
      throw new Error(`The backend never sent "${type}".`);
    }
    await new Promise<void>((resolveWait) => {
      waiters.push(resolveWait);
      setTimeout(resolveWait, 250);
    });
  }
}

await next("ready");
child.send({ root: null, type: "open-project" });
const opened = await next("open-window");
const url = new URL(opened.url ?? "");
const socket = new WebSocket(`ws://${url.host}/?token=${url.searchParams.get("token")}`);
await new Promise<void>((resolveOpen, reject) => {
  socket.addEventListener("open", () => resolveOpen());
  socket.addEventListener("error", () => reject(new Error("The window's socket would not open.")));
});

const pending = new Map<number, (frame: { error?: string; result?: unknown }) => void>();
socket.addEventListener("message", (event) => {
  // SAFETY: the backend's own server answers with JSON frames of this shape.
  const frame = JSON.parse(String(event.data)) as { error?: string; id?: number; result?: unknown };
  if (frame.id !== undefined) {
    pending.get(frame.id)?.(frame);
  }
});

let nextId = 1;
/** Call an RPC; resolves the result, or rejects with the backend's error text. */
function call(method: string, params?: unknown, timeoutMs = 120_000): Promise<unknown> {
  const id = nextId;
  nextId += 1;
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeoutMs);
    pending.set(id, (frame) => {
      clearTimeout(timer);
      if (frame.error === undefined) {
        resolveCall(frame.result);
      } else {
        reject(new Error(frame.error));
      }
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

/** A check: an RPC and what a working answer looks like. */
interface Check {
  name: string;
  params?: unknown;
  rpc: string;
  /** Run before the RPC is called. */
  prepare?: () => Promise<void>;
  /** How long the RPC may take, when longer than `call`'s default. */
  timeoutMs?: number;
  verify: (result: unknown) => string | null | Promise<string | null>;
}

const isNonEmptyArray = (what: string) => (result: unknown) =>
  Array.isArray(result) && result.length > 0
    ? null
    : `expected a non-empty ${what}, got ${JSON.stringify(result).slice(0, 80)}`;
const isArray = (result: unknown) => (Array.isArray(result) ? null : "expected an array");
const isObject = (result: unknown) =>
  typeof result === "object" && result !== null ? null : "expected an object";

const projectParent = join(scratch, "projects");
const repoRoot = resolve(desktopDir, "../..");

/**
 * Point the new project's `@jxsuite/*` dependencies at this checkout's packages, packed
 * (`lib/workspace-tarballs.ts`), with everything they depend on.
 *
 * The starter pins the versions it is released beside, which on the release pull request and in the
 * release lanes are not on npm yet, and everywhere else are the last release rather than the code
 * under test.
 */
async function installFromCheckout(): Promise<void> {
  const file = join(projectParent, "smoke", "package.json");
  // SAFETY: `createProject` just wrote this file from a starter's manifest.
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
  const workspaces = await readWorkspaces(repoRoot);
  const direct = new Set(jxDependencies(manifest));
  const seeds = workspaces.filter((w) => direct.has(w.name)).map((w) => w.dir);
  const packed = dependencyClosure(workspaces, seeds, "runtime");
  const destination = join(scratch, "tarballs");
  mkdirSync(destination, { recursive: true });
  const tarballs = new Map(
    workspaces
      .filter((w) => packed.has(w.dir))
      .map((w) => [w.name, packWorkspace(join(repoRoot, w.dir), destination)] as const),
  );
  writeFileSync(file, `${JSON.stringify(pinToTarballs(manifest, tarballs), null, 2)}\n`);
  console.log(`        installing ${[...tarballs.keys()].join(", ")} from this checkout`);
}
const checks: Check[] = [
  { name: "appInfo", rpc: "appInfo", verify: isObject },
  { name: "listStarters", rpc: "listStarters", verify: isNonEmptyArray("starter list") },
  {
    name: "createProject",
    params: {
      destination: { kind: "path", parent: projectParent },
      directory: "smoke",
      name: "smoke",
    },
    rpc: "createProject",
    verify: isObject,
  },
  { name: "listExtensionCatalog", rpc: "listExtensionCatalog", verify: isNonEmptyArray("catalog") },
  /* Before its install the new project resolves no extension, and these must still answer. */
  { name: "listExtensions", rpc: "listExtensions", verify: isArray },
  { name: "fetchProjectSchemas", rpc: "fetchProjectSchemas", verify: isObject },
  { name: "listFormats", rpc: "listFormats", verify: isArray },
  /* The app ships no extension, first-party ones included: a project gets @jxsuite/parser the way
     it gets any third-party extension, from its own install. So everything below that loads one
     installs first, as the app does when a project opens, and an extension the host happened to
     resolve (the monorepo's, when the staged backend runs from a checkout) proves nothing. The
     install is the project's own, through the backend's installer, but its `@jxsuite` packages are
     this checkout's, packed ({@link installFromCheckout}): the versions the starter pins are not
     on npm until this code is released. */
  {
    name: "dependenciesNeedInstall",
    rpc: "dependenciesNeedInstall",
    verify: (result) => (result === true ? null : "a new project reports nothing to install"),
  },
  {
    name: "installDependencies",
    prepare: installFromCheckout,
    rpc: "installDependencies",
    timeoutMs: 600_000,
    verify: (result) =>
      typeof result === "object" && result !== null && "ok" in result && result.ok === true
        ? null
        : `install failed: ${JSON.stringify(result).slice(0, 200)}`,
  },
  {
    name: "listFormats (installed)",
    rpc: "listFormats",
    verify: isNonEmptyArray("format list"),
  },
  /* The code tools load from the staged layout: the formatter's binding beside the bundle, and
     oxlint's CLI run by the backend's own runtime. The backend answers null by design when it
     cannot format, so only this check turns a missing binding into a failed build. */
  {
    name: "codeService (format)",
    params: { action: "format", payload: { code: "const  a  =  1" } },
    rpc: "codeService",
    verify: (result) =>
      typeof result === "object" &&
      result !== null &&
      "code" in result &&
      result.code === "const a = 1;"
        ? null
        : `the formatter did not format: ${JSON.stringify(result).slice(0, 120)}`,
  },
  {
    name: "codeService (lint)",
    params: { action: "lint", payload: { code: "debugger;" } },
    rpc: "codeService",
    verify: (result) =>
      JSON.stringify(result).includes("no-debugger")
        ? null
        : `the linter reported nothing for \`debugger;\`: ${JSON.stringify(result).slice(0, 120)}`,
  },
  {
    name: "listDirectory",
    params: { dir: "." },
    rpc: "listDirectory",
    verify: isNonEmptyArray("directory"),
  },
  {
    name: "readFile",
    // A new project's file, which is the name a scaffold writes (site-architecture.md §2.4).
    params: { path: NEW_PROJECT_FILE_NAME },
    rpc: "readFile",
    verify: (result) =>
      typeof result === "string" && result.includes("smoke")
        ? null
        : `${NEW_PROJECT_FILE_NAME} is not the new project's`,
  },
  { name: "discoverComponents", params: {}, rpc: "discoverComponents", verify: isArray },
  {
    name: "fetchPluginSchema",
    params: { src: "@jxsuite/parser/ContentCollection.class.json" },
    rpc: "fetchPluginSchema",
    verify: isObject,
  },
  {
    name: "buildSite",
    rpc: "buildSite",
    verify: (result) =>
      typeof result === "object" &&
      result !== null &&
      "routes" in result &&
      Number(result.routes) > 0
        ? null
        : `built no routes: ${JSON.stringify(result).slice(0, 120)}`,
  },
  {
    name: "previewSite",
    params: { route: "/" },
    rpc: "previewSite",
    /* An origin is not a preview. Every page it serves imports the runtime from it, and a bundle
       that resolves no package to build one from answered 500 there, so every page opened blank. */
    verify: async (result) => {
      if (
        typeof result !== "object" ||
        result === null ||
        !("url" in result) ||
        typeof result.url !== "string"
      ) {
        return "no preview origin";
      }
      for (const module of ["runtime.js", "eraser.js"]) {
        const response = await fetch(`${result.url}/__jx_live__/${module}`);
        if (!response.ok) {
          return `the preview origin answers ${response.status} for its ${module}`;
        }
      }
      return null;
    },
  },
];

let failed = 0;

/* The by-name resolution the compiler does from the backend's own directory, on the same runtime,
   resolving what `BACKEND_MODULES` staged. */
for (const name of ["lit-html", "@vue/reactivity", "@jxsuite/schema/schema.json"]) {
  const from = JSON.stringify(join(resolve(backend, ".."), "index.js"));
  const probe = Bun.spawnSync(
    [
      runtime,
      "-e",
      `console.log(require("node:module").createRequire(${from}).resolve(${JSON.stringify(name)}))`,
    ],
    { env, stderr: "pipe", stdout: "pipe" },
  );
  if (probe.exitCode === 0) {
    console.log(`  ok    ${name} resolves from the backend directory`);
  } else if (allowed.has(`resolve:${name}`)) {
    console.log(`  known ${name} does not resolve from the backend directory`);
  } else {
    console.log(`  FAIL  ${name} does not resolve from the backend directory`);
    failed += 1;
  }
}

/* The packages the bundle leaves external because they load files of their own (`BACKEND_NATIVES`),
   LOADED on the same runtime from the backend's directory: esbuild runs its platform binary and
   Arborist its own helpers. Resolving is not enough; a binary built for another
   platform resolves fine and fails here. */
const nativeProbes = {
  "@npmcli/arborist": `typeof load("@npmcli/arborist") === "function" || process.exit(1)`,
  esbuild: `load("esbuild").transform("let a = 1", { minify: true }).then((r) => r.code.length > 0 || process.exit(1))`,
} satisfies Record<string, string>;
for (const [name, probe] of Object.entries(nativeProbes)) {
  const from = JSON.stringify(join(resolve(backend, ".."), "index.js"));
  const loaded = Bun.spawnSync(
    [runtime, "-e", `const load = require("node:module").createRequire(${from}); ${probe}`],
    { env, stderr: "pipe", stdout: "pipe" },
  );
  if (loaded.exitCode === 0) {
    console.log(`  ok    ${name} loads from the backend directory`);
  } else if (allowed.has(`load:${name}`)) {
    console.log(`  known ${name} does not load from the backend directory`);
  } else {
    console.log(`  FAIL  ${name} does not load: ${loaded.stderr.toString().split("\n")[0]}`);
    failed += 1;
  }
}

/* The compiler's own addon is one file staged beside the bundle (`stageAddon`), and the loader
   inlined into the bundle finds it there. LOADED, on the runtime the backend runs on, and asked to
   do something: a file for another platform, or one that links a library this host lacks, is
   present and fails exactly here. */
{
  const dir = resolve(backend, "..");
  const addons = readdirSync(dir).filter((name) => /^jx-compiler\..+\.node$/.test(name));
  const probe =
    `const load = require("node:module").createRequire(${JSON.stringify(join(dir, "index.js"))}); ` +
    `const names = ${JSON.stringify(addons)}; let loaded = 0; ` +
    `for (const name of names) { try { if (/^\\d+\\./.test(load("./" + name).coreVersion())) loaded += 1; } catch {} } ` +
    `loaded > 0 || process.exit(1)`;
  const loaded = Bun.spawnSync([runtime, "-e", probe], { env, stderr: "pipe", stdout: "pipe" });
  if (addons.length > 0 && loaded.exitCode === 0) {
    console.log("  ok    the compiler addon loads from the backend directory");
  } else if (allowed.has("load:compiler-addon")) {
    console.log("  known the compiler addon does not load from the backend directory");
  } else {
    console.log(
      addons.length === 0
        ? "  FAIL  no compiler addon is staged beside the backend"
        : `  FAIL  the compiler addon does not load: ${loaded.stderr.toString().split("\n")[0]}`,
    );
    failed += 1;
  }
}

for (const check of checks) {
  try {
    await check.prepare?.();
    const result = await call(check.rpc, check.params, check.timeoutMs);
    if (verbose) {
      console.log(`        ${check.name} ->`, JSON.stringify(result).slice(0, 400));
    }
    const problem = await check.verify(result);
    if (problem === null) {
      console.log(`  ok    ${check.name}`);
    } else {
      throw new Error(problem);
    }
  } catch (error) {
    const known = allowed.has(check.name);
    console.log(
      `  ${known ? "known" : "FAIL "} ${check.name}: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
    );
    if (!known) {
      failed += 1;
    }
  }
}

/* Package operations run npm's installer in-process, which only the bundle can lose (its files are
   staged beside the bundle). They run in a project of their own, re-rooted onto this window, with a
   dependency-free package from the public registry, so adding and removing one is not a second
   install of the whole published @jxsuite graph the new site above already installed. */
const packageProject = join(scratch, "packages");
mkdirSync(packageProject, { recursive: true });
writeFileSync(
  join(packageProject, "package.json"),
  `${JSON.stringify({ name: "smoke-packages" })}\n`,
);
writeFileSync(
  join(packageProject, "project.json"),
  `${JSON.stringify({ name: "smoke-packages" })}\n`,
);
const packageChecks: Check[] = [
  {
    name: "setWindowProject",
    params: { root: packageProject },
    rpc: "setWindowProject",
    verify: isObject,
  },
  { name: "addPackage", params: { name: "ms" }, rpc: "addPackage", verify: () => null },
  {
    name: "listPackages (added)",
    rpc: "listPackages",
    verify: (result) =>
      Array.isArray(result) && JSON.stringify(result).includes('"ms"') ? null : "ms is not listed",
  },
  {
    name: "package-lock.json",
    rpc: "listDirectory",
    params: { dir: "." },
    verify: (result) =>
      JSON.stringify(result).includes("package-lock.json") ? null : "no package-lock.json",
  },
  { name: "removePackage", params: { name: "ms" }, rpc: "removePackage", verify: () => null },
  {
    name: "listPackages (removed)",
    rpc: "listPackages",
    verify: (result) =>
      Array.isArray(result) && !JSON.stringify(result).includes('"ms"')
        ? null
        : "ms is still listed",
  },
];
for (const check of packageChecks) {
  try {
    const result = await call(check.rpc, check.params);
    if (verbose) {
      console.log(`        ${check.name} ->`, JSON.stringify(result).slice(0, 400));
    }
    const problem = await check.verify(result);
    if (problem !== null) {
      throw new Error(problem);
    }
    console.log(`  ok    ${check.name}`);
  } catch (error) {
    const known = allowed.has(check.name);
    console.log(
      `  ${known ? "known" : "FAIL "} ${check.name}: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
    );
    if (!known) {
      failed += 1;
    }
  }
}

socket.close();
child.kill();
rmSync(scratch, { force: true, recursive: true });
console.log(failed === 0 ? "smoke: all checks passed" : `smoke: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
