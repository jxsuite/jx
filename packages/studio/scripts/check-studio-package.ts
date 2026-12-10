/**
 * What the package promises about itself, checked against the tree.
 *
 * Source-only: no build, no type-checker, about a second. It lives here rather than in the repo's
 * root `scripts/` so `scripts/ci/affected.ts` classifies it by its owning workspace instead of
 * failing open into the whole matrix.
 *
 * Six rules, each closing something that has gone wrong or that nothing else can see:
 *
 * 1. **The stylesheet list is the stylesheets.** `STUDIO_STYLESHEETS` must equal `styles/*.css` on
 *    disk. The document's link tags are generated from that list, so a sheet added to the directory
 *    and not to the list is never loaded — which is the 2.1.0 outage exactly, where the cloud
 *    editor shipped seven dead links and the build exited 0.
 * 2. **`files` covers what the package needs.** Every manifest path, every `PUBLISHED_EXTRAS` entry,
 *    and every relative import that escapes `src/`. `dist/codicon.ttf` was referenced by the
 *    shipped CSS and listed nowhere; `data/` is imported by six modules including `src/studio.ts`,
 *    so the package's own `.` export has never resolved from a tarball.
 * 3. **The layering rule.** `@jxsuite/studio` declares no backend package in any dependency field, and
 *    no module under `src/` imports one. `@jxsuite/server` is one PAL implementation's backend;
 *    depending on it would make the abstraction depend on an implementation, and would put the
 *    compiler, the importer and the extension catalogue into every studio install, the cloud's
 *    included. `scripts/check-dep-rules.ts` cannot catch this — it forbids only core-to-extension
 *    edges, and server and studio are both core, so the edge passes it silently.
 * 4. **The purity rule.** Only `src/hosting/stage.ts` may import `node:`. The other hosting modules
 *    are the contract, and a subscriber in a Worker, a Vite plugin or a Deno host must be able to
 *    read them.
 * 5. **`files` publishes no source maps.** Every bundle under `dist/` is built with linked maps, and
 *    they are large — about 24 MB beside the chunks, 21 MB beside the three Monaco workers. A
 *    `files` entry cannot subtract, so a directory entry under `dist/` ships every map in it. This
 *    happened: the workers gained maps while `files` still listed `dist/workers` whole, and that
 *    directory's share of the tarball more than doubled under a green build, because staging and
 *    the bundle budget both skip `**\/*.map`, so neither gate could see it. Only npm consumers
 *    paid.
 * 6. **The dependency table is the dependencies.** `specs/studio.md` §11 names every key of
 *    `dependencies`, and nothing else. The table went stale without anyone noticing, which is the
 *    failure `guidelineTokenFindings` in `scripts/check-styles.ts` exists for. The live spec is
 *    read only from the CLI entry point (the ungated `checks` job), so the studio suite drives the
 *    rule with fixture strings and does not need to rerun for every edit to the spec.
 *
 * Run in the CI `checks` job. Every rule is a pure function over an injected listing, so
 * `tests/check-studio-package.test.ts` can drive them with fixtures under `bun test`, which never
 * builds.
 */

import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JsonObject, JsonValue } from "@jxsuite/schema/types";
import { toPosixPath } from "./lib/posix-path";
import { PUBLISHED_EXTRAS, STUDIO_ASSETS, STUDIO_STYLESHEETS } from "../src/hosting/layout";

const PKG_DIR = resolve(import.meta.dir, "..");

/** The spec whose §11 lists the dependencies (rule 6). */
export const STUDIO_SPEC = resolve(PKG_DIR, "..", "..", "specs", "studio.md");

/** Packages that are a PAL implementation's backend rather than part of the abstraction. */
export const BACKEND_PACKAGES = ["@jxsuite/server", "@jxsuite/desktop"] as const;

export interface Problem {
  rule: string;
  detail: string;
}

/** @param onDisk - POSIX `styles/*.css` paths found in the package. */
export function stylesheetDrift(onDisk: readonly string[]): Problem[] {
  const declared = new Set(STUDIO_STYLESHEETS);
  const found = new Set(onDisk);
  const problems: Problem[] = [];
  for (const path of onDisk) {
    if (!declared.has(path)) {
      problems.push({
        detail: `${path} exists but is not in STUDIO_STYLESHEETS, so no document links it`,
        rule: "stylesheets",
      });
    }
  }
  for (const path of STUDIO_STYLESHEETS) {
    if (!found.has(path)) {
      problems.push({
        detail: `STUDIO_STYLESHEETS names ${path}, which is not on disk`,
        rule: "stylesheets",
      });
    }
  }
  return problems;
}

/** Does an npm `files` pattern cover `path`? A directory entry covers everything beneath it. */
export function filesCovers(patterns: readonly string[], path: string): boolean {
  return patterns.some((pattern) => {
    const p = pattern.replace(/^\.?\//, "").replace(/\/$/, "");
    if (p === path || path.startsWith(`${p}/`)) {
      return true;
    }
    // oxlint-disable-next-line unicorn/prefer-regexp-test -- `Glob#match` is Bun's glob matcher, not `String#match`; it has no `.test`.
    if (p.includes("*") && new Glob(p).match(path)) {
      return true;
    }
    /* A manifest DIRECTORY is covered when patterns reach inside it. `dist/chunks` ships as
       `dist/chunks/*.js` and `dist/chunks/*.css` rather than wholesale, deliberately: the directory
       also holds about 24 MB of source maps, and a `files` entry cannot subtract. */
    return p.startsWith(`${path}/`);
  });
}

/**
 * `files` entries that would publish a source map from `dist/` (rule 5).
 *
 * Decided from the pattern alone, because this check never builds: a directory entry or a glob is
 * probed with a hypothetical `<dir>/probe.js.map`, and an entry naming one file publishes a map
 * only if it names one. Only `dist/` is examined — it is the one tree the bundler writes maps into,
 * and `src` or `styles` listed whole are the source, not a build.
 */
export function publishedMaps(patterns: readonly string[]): Problem[] {
  return patterns.flatMap((pattern) =>
    publishesMaps(pattern)
      ? [
          {
            detail: `"${pattern}" publishes the source maps beside it — list the .js files instead, as dist/chunks/*.js does, because a files entry cannot subtract`,
            rule: "maps",
          },
        ]
      : [],
  );
}

/** Whether one `files` entry would publish a source map from `dist/`; see {@link publishedMaps}. */
function publishesMaps(pattern: string): boolean {
  const p = pattern.replace(/^\.?\//, "").replace(/\/$/, "");
  if (p.endsWith(".map")) {
    return true;
  }
  if (p !== "dist" && !p.startsWith("dist/")) {
    return false;
  }
  const glob = p.includes("*");
  const last = p.slice(p.lastIndexOf("/") + 1);
  if (!glob && last.includes(".")) {
    return false;
  }
  const dir = glob ? p.slice(0, p.lastIndexOf("/")) : p;
  return filesCovers([pattern], `${dir}/probe.js.map`);
}

/** Source with comments removed, so prose that quotes an import is not read as one. */
function code(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^[ \t]*\/\/.*$/gm, "");
}

/** Relative imports in `src/**` that escape `src/` — `../data/webdata.json` and its five siblings. */
export function escapingImports(sources: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const [file, source] of Object.entries(sources)) {
    for (const m of code(source).matchAll(/(?:from|import)\s+"(\.\.[^"]*)"/g)) {
      const spec = m[1]!;
      const resolved = posix.normalize(posix.join(posix.dirname(`src/${file}`), spec));
      if (!resolved.startsWith("src/") && !resolved.startsWith("..")) {
        out.add(resolved);
      }
    }
  }
  return [...out].toSorted();
}

export function publishGaps(patterns: readonly string[], escaping: readonly string[]): Problem[] {
  const needed = [...STUDIO_ASSETS.map((a) => a.path), ...PUBLISHED_EXTRAS, ...escaping];
  return needed.flatMap((path) =>
    filesCovers(patterns, path)
      ? []
      : [{ detail: `${path} is needed but no "files" pattern covers it`, rule: "files" }],
  );
}

export function backendDependencies(pkg: JsonObject): Problem[] {
  const problems: Problem[] = [];
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const value = pkg[field];
    const deps = isJsonObject(value) ? value : {};
    for (const name of BACKEND_PACKAGES) {
      if (name in deps) {
        problems.push({
          detail: `${field} names ${name} — a PAL implementation's backend. The abstraction must not depend on an implementation`,
          rule: "layering",
        });
      }
    }
  }
  return problems;
}

export function backendImports(sources: Record<string, string>): Problem[] {
  const problems: Problem[] = [];
  for (const [file, source] of Object.entries(sources)) {
    for (const name of BACKEND_PACKAGES) {
      if (new RegExp(String.raw`from\s+"${name}(?:/|")`).test(code(source))) {
        problems.push({ detail: `src/${file} imports ${name}`, rule: "layering" });
      }
    }
  }
  return problems;
}

/** The one module allowed to bind a runtime. Everything else under `src/` runs in a browser. */
export const NODE_IMPORT_ALLOWED = new Set(["hosting/stage.ts"]);

export function nodeImports(sources: Record<string, string>): Problem[] {
  const problems: Problem[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (NODE_IMPORT_ALLOWED.has(file)) {
      continue;
    }
    const stripped = source.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^[ \t]*\/\/.*$/gm, "");
    if (/from\s+"node:/.test(stripped)) {
      problems.push({
        detail: `src/${file} imports node: — the hosting contract has to be readable from a Worker, a Vite plugin or a Deno host`,
        rule: "purity",
      });
    }
  }
  return problems;
}

/** Package names in the first cell of each row of studio.md §11, or `null` without that heading. */
export function dependencyTable(specMd: string): string[] | null {
  const lines = specMd.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## 11. "));
  if (start === -1) {
    return null;
  }
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3} /.test(line)) {
      break;
    }
    if (line.startsWith("|")) {
      const cell = line.split("|")[1] ?? "";
      for (const m of cell.matchAll(/`([^`]+)`/g)) {
        names.push(m[1]!);
      }
    }
  }
  return names;
}

/** Rule 6: the §11 table and `dependencies` name the same packages. */
export function dependencyTableDrift(
  specMd: string,
  dependencies: Record<string, string>,
): Problem[] {
  const listed = dependencyTable(specMd) ?? [];
  if (listed.length === 0) {
    return [
      {
        detail:
          "studio.md §11's table parsed to no packages; the table moved, and this rule stopped checking anything",
        rule: "dependencies",
      },
    ];
  }
  const table = new Set(listed);
  const problems: Problem[] = [];
  for (const name of Object.keys(dependencies)) {
    if (!table.has(name)) {
      problems.push({
        detail: `package.json declares ${name}, which studio.md §11 does not list; add a row saying what Studio uses it for`,
        rule: "dependencies",
      });
    }
  }
  for (const name of table) {
    if (!(name in dependencies)) {
      problems.push({
        detail: `studio.md §11 lists ${name}, which package.json does not declare`,
        rule: "dependencies",
      });
    }
  }
  return problems;
}

/** Whether a package.json member is a list of strings, the only shape `files` takes. */
function isStringList(value: JsonValue | undefined): value is string[] {
  return Array.isArray(value) && value.every((entry) => isString(entry));
}

/** The string-valued members of a manifest map, which is all `dependencies` holds. */
function stringValues(map: JsonObject): Record<string, string> {
  return Object.fromEntries(
    Object.entries(map).filter((entry): entry is [string, string] => isString(entry[1])),
  );
}

function readSources(dir: string) {
  const out: Record<string, string> = {};
  for (const rawRel of new Glob("**/*.ts").scanSync(dir)) {
    const rel = toPosixPath(rawRel);
    out[rel] = readFileSync(join(dir, rel), "utf8");
  }
  return out;
}

export function analyze(root = PKG_DIR, specMd?: string): Problem[] {
  // SAFETY: a package.json is a JSON object: npm, bun and every workspace tool refuse anything else.
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as JsonObject;
  const files = isStringList(pkg.files) ? pkg.files : [];
  const sources = readSources(join(root, "src"));
  const sheets = [...new Glob("styles/*.css").scanSync(root)].map((f) => toPosixPath(f)).toSorted();
  return [
    ...stylesheetDrift(sheets),
    ...publishGaps(files, escapingImports(sources)),
    ...publishedMaps(files),
    ...backendDependencies(pkg),
    ...backendImports(sources),
    ...nodeImports(sources),
    ...(specMd === undefined
      ? []
      : dependencyTableDrift(
          specMd,
          isJsonObject(pkg.dependencies) ? stringValues(pkg.dependencies) : {},
        )),
  ];
}

/** The report, as lines. Pure, so the runner is one call and the test does not spy on a console. */
export function report(problems: readonly Problem[]): string[] {
  if (problems.length === 0) {
    return [
      `✓ check-studio-package: ${STUDIO_STYLESHEETS.length} stylesheet(s) declared and present, ` +
        `${STUDIO_ASSETS.length} manifest entr(ies) publishable, no source map published, ` +
        `no backend dependency, ` +
        `node: confined to the stager, studio.md §11 lists every dependency.`,
    ];
  }
  return [
    "",
    "@jxsuite/studio does not keep its own promises:",
    "",
    ...problems
      .toSorted((a, b) => a.rule.localeCompare(b.rule))
      .map((p) => `  [${p.rule}] ${p.detail}`),
    "",
    "  See the header of scripts/check-studio-package.ts for what each rule is for.",
  ];
}

if (import.meta.main) {
  const problems = analyze(PKG_DIR, readFileSync(STUDIO_SPEC, "utf8"));
  console.log(report(problems).join("\n"));
  process.exit(problems.length > 0 ? 1 : 0);
}
