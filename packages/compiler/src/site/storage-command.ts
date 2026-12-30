/**
 * Storage command: `jx storage optimize` and `jx storage prune` (specs/storage.md §6.2, §6.3).
 *
 * Both reach a store through the `stores` capability of the project's extensions, as a build does,
 * so this module names no provider.
 *
 * @module storage-command
 */

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { AssetStore } from "@jxsuite/schema/asset-store";
import { errorMessage } from "@jxsuite/schema/parse";
import { loadAssetStores } from "./asset-stores.ts";
import { buildProjectExtensionRegistry } from "./format-host.ts";
import { loadProjectConfig } from "./site-loader.ts";
import { KEEP_SIZES_DAYS, optimizeStore, pruneStore } from "./store-sizes.ts";

const USAGE = `Usage: jx storage optimize [root] [--store <name>]
       jx storage prune [root] [--store <name>] [--yes]`;

const OPTIONS = { store: { type: "string" }, yes: { type: "boolean" } } as const;

/** The stores a command acts on: the one named, or every one the project declares. */
async function chosenStores(projectRoot: string, name?: string): Promise<AssetStore[]> {
  const { config } = loadProjectConfig(projectRoot);
  const registry = await buildProjectExtensionRegistry(projectRoot, config);
  const { errors, stores } = await loadAssetStores(registry, config, projectRoot);
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
  const chosen = name === undefined ? stores : stores.filter((store) => store.name === name);
  if (chosen.length === 0) {
    throw new Error(
      name === undefined
        ? "project.json declares no store."
        : `project.json declares no store named "${name}".`,
    );
  }
  return chosen;
}

/** Make a store's missing sizes, and say what happened. Answers whether every image has its own. */
async function optimize(store: AssetStore, projectRoot: string): Promise<boolean> {
  const { failures, made, total } = await optimizeStore(store, projectRoot);
  console.log(`${store.name}: made the sizes of ${made} of ${total} image(s).`);
  for (const { error, path } of failures) {
    console.error(`  ${path}: ${error}`);
  }
  return failures.length === 0;
}

/** List a store's unused sizes, and remove them when told to. */
async function prune(store: AssetStore, confirmed: boolean): Promise<boolean> {
  const paths = await pruneStore(store, !confirmed);
  for (const path of paths) {
    console.log(`  ${path}`);
  }
  if (paths.length === 0) {
    console.log(`${store.name}: no size is both unused and more than ${KEEP_SIZES_DAYS} days old.`);
  } else if (confirmed) {
    console.log(`${store.name}: removed ${paths.length} size(s).`);
  } else {
    console.log(
      `${store.name}: ${paths.length} size(s) would be removed. A site published before their ` +
        `images were changed may still use them, so publish it first. Then run this again with ` +
        `--yes.`,
    );
  }
  return true;
}

/**
 * Run `jx storage`. A store that fails is reported and the rest still run.
 *
 * @param {string} cwd - What a relative project root is resolved against
 * @param {readonly string[]} argv - The arguments after `storage`
 * @returns {Promise<boolean>} Whether everything asked for was done
 * @throws {Error} When the arguments make no command, or the project declares no such store
 */
export async function runStorage(cwd: string, argv: readonly string[]): Promise<boolean> {
  const [verb, ...rest] = argv;
  if (verb !== "optimize" && verb !== "prune") {
    throw new Error(`Unknown storage subcommand: ${verb ?? "(none)"}\n${USAGE}`);
  }
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, args: rest, options: OPTIONS });
  } catch (error) {
    throw new Error(`${errorMessage(error)}\n${USAGE}`, { cause: error });
  }
  const { positionals, values } = parsed;
  const projectRoot = resolve(cwd, positionals[0] ?? ".");
  let done = true;
  for (const store of await chosenStores(projectRoot, values.store)) {
    try {
      const ok =
        verb === "optimize"
          ? await optimize(store, projectRoot)
          : await prune(store, values.yes === true);
      done &&= ok;
    } catch (error) {
      console.error(`${store.name}: ${errorMessage(error)}`);
      done = false;
    }
  }
  return done;
}
