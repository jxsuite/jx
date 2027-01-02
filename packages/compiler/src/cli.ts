#!/usr/bin/env node
/**
 * Jx — Unified CLI for the Jx platform
 *
 * Commands: jx build [project-root] [--verbose] [--no-clean] [--include-held]
 * [--no-optimize-images] jx schema [project-root] jx validate [project-root]
 *
 * @module jx-cli
 */

import { relative, resolve } from "node:path";
import { errorMessage } from "@jxsuite/schema/parse";
import type { DbPushOptions } from "./site/db-push.ts";

// The CLI body runs inside an async function rather than via top-level await: when a test pulls this
// Entry in with a dynamic import(), Bun's test runtime drops the continuation after a top-level await
// (it never resumes on Windows), so the build step would silently never run. `ready` lets the
// In-process CLI harness await the same sequence.
async function main() {
  const args = process.argv.slice(2);
  const [command] = args;

  if (!command || command === "--help" || command === "-h") {
    console.log(`Usage: jx <command> [options]

Commands:
  build [root]     Build a Jx site to dist/
  dev [root]       Start the dev server (requires @jxsuite/server and Bun)
  preview [root]   Serve an already-built dist/ directory
  schema [root]    Generate project.schema.json + document.schema.json from project.json#/extensions
  validate [root]  Validate the whole project: project.json, documents, classes, and fragments
  convert <paths…> Move documents and the project file between .json and .jxn, repairing references
  migrate [root]   Repair references to extension paths an installed version has moved
  format [paths…]  Format .jxn files and the code they hold (requires @jxsuite/server and Bun)
  db push [root]   Sync data tables, then section owners' steps, to their connections (additive-only)
  storage optimize [root]  Make the missing optimized sizes of the images in external stores
  storage prune [root]     List the optimized sizes whose image is gone, and remove them with --yes

Options:
  --verbose      Print detailed build progress
  --no-clean     Don't clean outDir before building
  --include-held Keep entries a content type's hold rules match, for a preview
  --no-optimize-images  Publish images as they are, whatever images.optimize says (also
                 JX_IMAGES_OPTIMIZE=false in the environment)
  --port <n>     dev/preview: port to listen on (default 3000 / 4173)
  --dry-run      db push, convert, migrate: say what would happen and change nothing
  --connection   db push: restrict to one connection name
  --store <name> storage: only this store (default: every store the project declares)
  --yes          storage prune: remove what is listed
  --strict       validate: fail on an overlay or accessibility lint error, not only a schema error
  --to <format>  convert: jxn or json
  --drop-comments convert: convert a .jxn file to .json even though it has comments
  --check        format: write nothing, and fail when a file would change`);
    process.exit(0);
  }

  // The server's own commands, which read their arguments themselves.
  if (command === "convert" || command === "format" || command === "migrate") {
    try {
      if (command === "convert") {
        const { runConvert } = await import("./site/convert-command.ts");
        runConvert(process.cwd(), args.slice(1));
      } else if (command === "migrate") {
        const { runMigrate } = await import("./site/migrate-command.ts");
        runMigrate(process.cwd(), args.slice(1));
      } else {
        const { runFormat } = await import("./site/format-command.ts");
        runFormat(process.cwd(), args.slice(1));
      }
    } catch (error) {
      console.error(errorMessage(error));
      process.exit(1);
    }
    return;
  }

  if (command === "storage") {
    try {
      const { runStorage } = await import("./site/storage-command.ts");
      if (await runStorage(process.cwd(), args.slice(1))) {
        return;
      }
    } catch (error) {
      console.error(errorMessage(error));
    }
    process.exit(1);
  }

  // `db push` is a two-word command; normalize it before the flag/positional split.
  const isDb = command === "db";
  const dbSubcommand = isDb ? args[1] : null;
  const rest = args.slice(isDb ? 2 : 1);
  const flags = new Set<string>();
  const positionals: string[] = [];
  let connectionArg: string | undefined;
  let portArg: number | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (arg === "--connection") {
      index += 1;
      connectionArg = rest[index];
    } else if (arg === "--port") {
      index += 1;
      const parsed = Math.trunc(Number(rest[index] ?? ""));
      if (Number.isFinite(parsed) && parsed >= 0) {
        portArg = parsed;
      }
    } else if (arg.startsWith("--")) {
      flags.add(arg);
    } else {
      positionals.push(arg);
    }
  }
  const [positional] = positionals;
  const projectRoot = resolve(positional ?? ".");

  if (isDb) {
    if (dbSubcommand !== "push") {
      console.error(
        `Unknown db subcommand: ${dbSubcommand ?? "(none)"}\nUsage: jx db push [root] [--dry-run] [--connection <name>]`,
      );
      process.exit(1);
    }
    const dryRun = flags.has("--dry-run");
    let sectionFailed = false;
    try {
      const { dbPush } = await import("./site/db-push.ts");
      const pushOptions: DbPushOptions = { dryRun };
      if (connectionArg !== undefined) {
        pushOptions.connection = connectionArg;
      }
      const { results, sections, bindingsPatched, wranglerPath } = await dbPush(
        projectRoot,
        pushOptions,
      );
      for (const result of results) {
        const mode = result.applied ? "applied" : "dry-run";
        console.log(
          `${result.connection} (${result.provider}) — ${result.tables.length} table(s), ` +
            `${result.statements.length} statement(s) [${mode}]`,
        );
        for (const statement of result.statements) {
          console.log(`  ${statement}`);
        }
        for (const warning of result.warnings) {
          console.warn(`  warning: ${warning}`);
        }
      }
      for (const section of sections) {
        const mode = section.applied ? "applied" : "dry-run";
        console.log(`${section.section} (section) — ${section.steps.length} step(s) [${mode}]`);
        for (const step of section.steps) {
          console.log(`  ${step.sql ?? step.summary}`);
        }
        for (const warning of section.warnings) {
          console.warn(`  warning: ${warning}`);
        }
        if (section.error !== undefined) {
          console.error(`  error: ${section.error}`);
        }
      }
      if (bindingsPatched && wranglerPath) {
        console.log(`Updated bindings in ${relative(projectRoot, wranglerPath)}`);
      }
      sectionFailed = sections.some((section) => section.error !== undefined);
    } catch (error) {
      console.error(`db push failed: ${errorMessage(error)}`);
      process.exit(1);
    }
    // A section owner's failure prints with the whole push, then fails the command.
    if (sectionFailed) {
      process.exit(1);
    }
    return;
  }

  if (command === "build") {
    const verbose = flags.has("--verbose");
    const clean = !flags.has("--no-clean");
    const includeHeld = flags.has("--include-held");

    console.log(`Building site from ${projectRoot}...`);

    try {
      const { buildSite } = await import("./site/site-build.ts");
      const { imagesOptimizeOff } = await import("./site/site-loader.ts");
      const optimizeImages =
        !flags.has("--no-optimize-images") && !imagesOptimizeOff(process.env.JX_IMAGES_OPTIMIZE);
      const result = await buildSite(projectRoot, {
        clean,
        includeHeld,
        optimizeImages,
        verbose,
      });

      if (result.errors.length > 0) {
        console.error(`\nBuild completed with ${result.errors.length} error(s):`);
        for (const err of result.errors) {
          console.error(`  - ${err}`);
        }
        process.exit(1);
      }

      console.log(`\nDone: ${result.routes} routes → ${result.files} files`);
    } catch (error) {
      console.error(`Build failed: ${errorMessage(error)}`);
      process.exit(1);
    }
  } else if (command === "dev") {
    try {
      const { runDev } = await import("./site/dev-command.ts");
      runDev(projectRoot, portArg);
    } catch (error) {
      console.error(errorMessage(error));
      process.exit(1);
    }
  } else if (command === "preview") {
    const { existsSync } = await import("node:fs");
    const distDir = resolve(projectRoot, "dist");
    if (!existsSync(distDir)) {
      console.error(`No build output at ${distDir} — run \`jx build\` first.`);
      process.exit(1);
    }
    const { startPreviewServer } = await import("./site/preview-server.ts");
    const port = portArg ?? 4173;
    startPreviewServer(distDir, port, projectRoot);
    console.log(`Previewing ${distDir} at http://localhost:${port}`);
  } else if (command === "schema") {
    try {
      const { writeProjectSchemas } = await import("./site/schema-command.ts");
      const { projectSchemaPath, documentSchemaPath } = await writeProjectSchemas(projectRoot);
      console.log(`Wrote ${relative(projectRoot, projectSchemaPath)}`);
      console.log(`Wrote ${relative(projectRoot, documentSchemaPath)}`);
    } catch (error) {
      console.error(`Schema generation failed: ${errorMessage(error)}`);
      process.exit(1);
    }
  } else if (command === "validate") {
    try {
      const { formatProjectTreeIssues, formatProjectTreeLint, validateProjectTree } =
        await import("./site/validate-command.ts");
      const result = await validateProjectTree(projectRoot, { strict: flags.has("--strict") });
      const lintLines = formatProjectTreeLint(result);
      if (result.valid) {
        console.log(`Project is valid (${result.checked} files checked in ${projectRoot})`);
        // Advisory: the tree is well-formed, and these are judgements about it (spec §8.7, §8.8).
        for (const line of lintLines) {
          console.log(line);
        }
      } else {
        console.error(`Project is INVALID (${projectRoot}):`);
        for (const line of [...formatProjectTreeIssues(result), ...lintLines]) {
          console.error(line);
        }
        process.exit(1);
      }
    } catch (error) {
      console.error(`Validation failed: ${errorMessage(error)}`);
      process.exit(1);
    }
  } else {
    console.error(`Unknown command: ${command}\nRun "jx --help" for usage.`);
    process.exit(1);
  }
}

// oxlint-disable-next-line unicorn/prefer-top-level-await
export const ready = main();
