/**
 * Migrate command: `jx migrate` is the project's `@jxsuite/server/migrate`, run under Bun. The
 * document sweep that repairs references is the server's.
 *
 * @module migrate-command
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { ProcessLike } from "./dev-command.ts";
import { resolveServerEntry, runServerCommand } from "./server-command.ts";

/**
 * Resolve the project's migration.
 *
 * @param projectRoot - Absolute project root.
 * @throws {Error} When the server package is not installed.
 */
export function resolveMigrateEntry(projectRoot: string): string {
  return resolveServerEntry(projectRoot, "migrate");
}

/**
 * Spawn the migration under Bun.
 *
 * @param projectRoot - Absolute project root.
 * @param argv - The arguments after the command.
 * @param spawnImpl - Injectable for tests.
 * @param proc - Injectable for tests.
 */
export function runMigrate(
  projectRoot: string,
  argv: readonly string[],
  spawnImpl: typeof spawn = spawn,
  proc: ProcessLike = process,
): ChildProcess {
  return runServerCommand("migrate", projectRoot, argv, spawnImpl, proc);
}
