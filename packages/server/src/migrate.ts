/**
 * `jx migrate`: repair a project's references to extension paths that have moved
 * (specs/extensions.md §4.1).
 *
 * The moves come from the manifests of the extensions the project has INSTALLED, so a project is
 * brought to the version it will build with and never ahead of it. Studio runs the same pass after
 * it updates or installs a project's packages. Running it again changes nothing.
 *
 * @docs framework/build/cli
 */
import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { buildInstalledExtensionRegistry } from "@jxsuite/compiler/format-host";
import { loadProjectConfig } from "@jxsuite/compiler/site-loader";
import { extensionMoves, rewriteMovedRefs } from "@jxsuite/schema/extension-moves";
import type { FormatRegistry, ValueEdit } from "@jxsuite/schema/format-registry";
import { errorMessage } from "@jxsuite/schema/parse";
import type { JsonValue } from "@jxsuite/schema/types";
import type { PackageOpResult } from "@jxsuite/protocol";
import { scanFiles } from "./fs-glob.ts";
import { invalidateReferenceCache } from "./refactor/index.ts";
import { documentGlob, fwd, parseDoc, skipScanPath } from "./refactor/scan.ts";

/** What happened to one file. */
export interface MigrateRow {
  changes: ValueEdit[];
  /** The file, project-relative. */
  path: string;
  /** Why it still names the old paths, or null when it was repaired. */
  problem: string | null;
}

/**
 * The file's own text with each old path replaced, or null when that is not the same edit.
 *
 * Tried before the format's serializer, which for Markdown lays the whole file out again to change
 * one path. The replacement is kept only if it parses to exactly the repaired document, so a file
 * that also names the old path in prose falls through to the serializer and keeps its prose.
 */
async function replacedInPlace(
  file: string,
  text: string,
  repaired: JsonValue,
  changes: readonly ValueEdit[],
  formats: FormatRegistry,
): Promise<string | null> {
  let replaced = text;
  for (const { from, to } of changes) {
    replaced = replaced.replaceAll(from, to);
  }
  const { doc } = await parseDoc(file, replaced, formats);
  return isDeepStrictEqual(doc, repaired) ? replaced : null;
}

/**
 * Repair every document of a project.
 *
 * @param root - The project root.
 * @param options - `dryRun` says what would change and writes nothing.
 * @returns One row per file that names a moved path; empty when none does.
 */
export async function migrateProject(
  root: string,
  options: { dryRun?: boolean } = {},
): Promise<MigrateRow[]> {
  const { config } = loadProjectConfig(root);
  const { registry } = await buildInstalledExtensionRegistry(root, config);
  const moves = extensionMoves(registry.extensions.map((extension) => extension.manifest));
  const rows: MigrateRow[] = [];
  if (moves.size === 0) {
    return rows;
  }
  const former = [...moves.keys()];
  try {
    for await (const match of scanFiles(documentGlob(registry.formats), root)) {
      if (skipScanPath(match)) {
        continue;
      }
      const file = resolve(root, match);
      const text = await readFile(file, "utf8");
      // A file that never spells an old path is not parsed, so it cannot be reported or reformatted.
      if (!former.some((path) => text.includes(path))) {
        continue;
      }
      const row: MigrateRow = { changes: [], path: fwd(relative(root, file)), problem: null };
      try {
        const { doc, rewrite, serialize } = await parseDoc(fwd(file), text, registry.formats);
        row.changes = rewriteMovedRefs(doc, moves);
        if (row.changes.length === 0) {
          continue;
        }
        const repaired =
          (await replacedInPlace(fwd(file), text, doc, row.changes, registry.formats)) ??
          (await serialize?.(doc)) ??
          (await rewrite?.(row.changes));
        if (repaired === undefined) {
          row.problem = "its format cannot be written back";
        } else if (options.dryRun !== true) {
          await writeFile(file, repaired);
        }
      } catch (error) {
        row.problem = errorMessage(error);
      }
      rows.push(row);
    }
  } finally {
    invalidateReferenceCache(root);
  }
  return rows.toSorted((a, b) => a.path.localeCompare(b.path));
}

/**
 * A finished package operation with the project's references brought along. The packages changed
 * whether or not this succeeds, so a failure here is reported in the result and never turns it into
 * a failed operation.
 */
export async function withMigration(
  root: string,
  result: PackageOpResult,
): Promise<PackageOpResult> {
  if (!result.ok) {
    return result;
  }
  try {
    const rows = await migrateProject(root);
    if (rows.length === 0) {
      return result;
    }
    const repaired = rows.filter((row) => row.problem === null);
    return {
      ...result,
      migrated: {
        files: repaired.map((row) => row.path),
        problems: rows.flatMap((row) =>
          row.problem === null ? [] : [{ error: row.problem, path: row.path }],
        ),
        references: repaired.reduce((total, row) => total + row.changes.length, 0),
      },
    };
  } catch (error) {
    return {
      ...result,
      migrated: {
        files: [],
        problems: [{ error: errorMessage(error), path: "" }],
        references: 0,
      },
    };
  }
}

/**
 * Run `jx migrate`.
 *
 * @param argv - The arguments after the command: `[root] [--dry-run]`.
 * @param print - Where the report goes.
 * @returns The exit code: 1 when a file still names an old path.
 */
export async function runMigrate(
  argv: readonly string[],
  print: (line: string) => void = console.log,
): Promise<number> {
  let root = process.cwd();
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--root") {
      index += 1;
      root = resolve(argv[index] ?? root);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--")) {
      print("Usage: jx migrate [root] [--dry-run]");
      return 2;
    } else {
      root = resolve(root, arg);
    }
  }
  let rows: MigrateRow[];
  try {
    rows = await migrateProject(root, { dryRun });
  } catch (error) {
    print(errorMessage(error));
    return 1;
  }
  if (rows.length === 0) {
    print("Nothing to migrate: no document names an extension path that has moved.");
    return 0;
  }
  for (const row of rows) {
    if (row.problem !== null) {
      print(`${row.path}: ${row.problem}`);
      continue;
    }
    print(`${row.path}${dryRun ? " would change" : ""}`);
    for (const change of row.changes) {
      print(`  ${change.from} → ${change.to}`);
    }
  }
  return rows.some((row) => row.problem !== null) ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await runMigrate(process.argv.slice(2));
}
