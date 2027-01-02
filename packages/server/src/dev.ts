/**
 * Dev-server CLI entry — what `jx dev` spawns under Bun in a standalone project.
 *
 * Usage: bun @jxsuite/server/dev [--root <dir>] [--port <n>]
 *
 * For a site project (a project.json at the root), the entry builds the site up front, serves the
 * built pages from dist/ ahead of the static-source fallback, and rebuilds before each live-reload
 * broadcast so the browser always reloads into fresh output. Argument parsing, the middleware
 * factory and the startup are exported for tests; the server boots only when executed directly
 * (import.meta.main).
 *
 * @module @jxsuite/server/dev
 */

import { directoryRedirect, resolvePreviewFile } from "@jxsuite/compiler/preview-server";
import { join, resolve } from "node:path";
import { errorMessage } from "@jxsuite/schema/parse";
import type { SiteServerEntry } from "@jxsuite/compiler/server-request";
import type { JsonObject } from "@jxsuite/schema/types";
import { projectDevEnv } from "./dev-vars.ts";
import { problem } from "./problem.ts";
import { runSiteServerExport, withProjectMediaType } from "./resolve.ts";
import { answerServerRequest } from "./server-request.ts";
import { createDevServer } from "./server.ts";
import { injectSSE } from "./watch.ts";
import { hasProjectFile } from "@jxsuite/schema/project-file/node";

export interface DevArgs {
  port: number;
  root: string;
}

/**
 * Parse `--root`/`--port` (plus an optional positional root) into dev-server options.
 *
 * @param {string[]} argv - Raw arguments (process.argv.slice(2))
 * @returns {DevArgs} Resolved root and port (default 3000)
 */
export function parseDevArgs(argv: string[]): DevArgs {
  let root = ".";
  let port = 3000;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--root") {
      index += 1;
      root = argv[index] ?? root;
    } else if (arg === "--port") {
      index += 1;
      const parsed = Math.trunc(Number(argv[index] ?? ""));
      if (Number.isFinite(parsed) && parsed >= 0) {
        port = parsed;
      }
    } else if (!arg.startsWith("--")) {
      root = arg;
    }
  }
  return { port, root: resolve(root) };
}

/**
 * Middleware serving built pages from `<root>/dist` for page-like GET requests. Directory URLs map
 * to their index.html, redirecting to the trailing-slash spelling first, and a route to its
 * `<route>.html`; anything not present in dist falls through to the dev server's static-source
 * handling.
 *
 * @param {string} root - Absolute project root
 * @returns {(req: Request, url: URL) => Response | null}
 */
export function createDistMiddleware(
  root: string,
): (req: Request, url: URL) => Promise<Response | null> {
  const distDir = join(root, "dist");
  return async (req, url) => {
    if (req.method !== "GET") {
      return null;
    }
    const filePath = resolvePreviewFile(distDir, decodeURIComponent(url.pathname));
    if (!filePath) {
      return null;
    }
    const location = directoryRedirect(url, filePath);
    if (location) {
      return new Response(null, { headers: { Location: location }, status: 307 });
    }
    // Built pages get the live-reload client, like the server's own .html responses
    if (filePath.endsWith(".html")) {
      const html = await Bun.file(filePath).text();
      return new Response(injectSSE(html), {
        headers: { "Cache-Control": "no-cache", "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return withProjectMediaType(
      new Response(Bun.file(filePath), { headers: { "Cache-Control": "no-cache" } }),
      root,
      filePath,
    );
  };
}

/** One server entry the last build collected: the export, and where the site worker imports it from. */
export type { SiteServerEntry as ServerEntry } from "@jxsuite/compiler/server-request";

/** The route every server function is served at, before the deployment base `server.ts` strips. */
const SERVER_FUNCTION_ROUTE = "/_jx/server/";

/**
 * The arguments object a call posted. The worker reads its body the same way: anything that is not
 * JSON is an empty argument object, so a function never sees the failure of a malformed request.
 */
async function readArguments(req: Request): Promise<JsonObject> {
  try {
    /* SAFETY: trust boundary. The body is whatever JSON the caller posted, and a compiled page posts
       the entry's `arguments` object. The function receives it exactly as the worker passes it. */
    return (await req.json()) as JsonObject;
  } catch {
    return {};
  }
}

/**
 * Middleware that stands in for the site worker's server-function routes (server.md §2): answers
 * `POST /_jx/server/<export>` for each entry the last build collected, and `null` for anything
 * else, so the request falls through to the next middleware.
 *
 * It answers as the worker does, because a built page calls both the same way: the function's
 * return value as JSON, `null` for `undefined`, and `{ ok: false, error }` with status 500 when it
 * cannot be called. The function receives `env` as the extension mounts do (`projectDevEnv`:
 * `process.env` under the project's `.dev.vars`), so it reads the same secrets in development.
 *
 * Each module is resolved as the worker bundle resolves it, from the project root: a `./` path
 * against the root, a document's own server script (`jx-script:pages/x.json#server`, spec.md §23.2)
 * from that document, any other specifier through the project's own `package.json`. It applies no
 * containment check, because the module path comes from the build and never from the request;
 * containment stays in the `/__jx_server__` proxy, where the request names the module.
 *
 * @param {string} root - Absolute project root
 * @param {() => readonly SiteServerEntry[]} entries - The last build's collected entries, read per
 *   request
 * @returns {(req: Request, url: URL) => Promise<Response | null>}
 */
export function createServerFunctionMiddleware(
  root: string,
  entries: () => readonly SiteServerEntry[],
): (req: Request, url: URL) => Promise<Response | null> {
  return async (req, url) => {
    if (req.method !== "POST" || !url.pathname.startsWith(SERVER_FUNCTION_ROUTE)) {
      return null;
    }
    const name = url.pathname.slice(SERVER_FUNCTION_ROUTE.length);
    const entry = entries().find((candidate) => candidate.exportName === name);
    if (!entry) {
      return problem("notFound", `The last build collected no server function "${name}"`);
    }

    if (entry.request) {
      return answerServerRequest(entry.request, await readArguments(req), projectDevEnv(root));
    }

    const args = await readArguments(req);
    const result = await runSiteServerExport(root, entry, args, projectDevEnv(root));
    if (result.ok) {
      return Response.json(result.value ?? null);
    }
    return Response.json({ error: result.message, ok: false }, { status: 500 });
  };
}

export interface DevServerHandle {
  port: number;
  stop: () => void;
}

/**
 * Boot the dev server for a root. Site projects (a project.json at the root) are built up front and
 * rebuilt before every live-reload broadcast, with built pages served from dist/.
 *
 * @param {DevArgs} args - Resolved root and port
 * @returns {Promise<DevServerHandle>} The listening server
 */
export async function startDev({ port, root }: DevArgs): Promise<DevServerHandle> {
  const isSite = hasProjectFile(root);

  let building = Promise.resolve();
  // What the last build collected, which the server-function route answers from.
  let serverEntries: readonly SiteServerEntry[] = [];
  const rebuild = () => {
    const build = async () => {
      const { buildSite } = await import("@jxsuite/compiler/site");
      // A dev server shows authors their work, so entries a project holds back stay in it. It
      // Serves every locale from its own origin, so an `origin`-routed site is built as one
      // Prefixed tree rather than one root per locale (site-architecture.md §13.8).
      const result = await buildSite(root, {
        includeHeld: true,
        localeRoots: false,
        verbose: false,
      });
      ({ serverEntries } = result);
      for (const err of result.errors) {
        console.error(`  build error: ${err}`);
      }
    };
    // Runs after the build before it whether that one worked or not: one save that does not read
    // Must not stop every rebuild after it.
    building = building.then(build, build);
    return building;
  };

  if (isSite) {
    console.log(`Building ${root}...`);
    await rebuild();
  }

  // The built pages call the site worker's routes, and `jx dev` has no worker, so it answers them
  // From the entries the last build collected, ahead of the built pages.
  const serverFunctions = createServerFunctionMiddleware(root, () => serverEntries);
  const distPages = createDistMiddleware(root);
  const siteMiddleware = async (req: Request, url: URL) =>
    (await serverFunctions(req, url)) ?? (await distPages(req, url));

  /* SAFETY: createDevServer always calls Bun.serve with a hostname and TCP port, never a unix
     socket, so the returned Server's `port` (typed `number | undefined` for the socket case) is a
     number; its promise-returning `stop()` satisfies `() => void`. */
  return (await createDevServer({
    port,
    root,
    ...(isSite && {
      middleware: siteMiddleware,
      watch: { preReload: () => rebuild(), reloadOnAnyChange: true },
    }),
  })) as DevServerHandle;
}

/**
 * What to tell someone whose dev server did not start.
 *
 * @param {unknown} error - What `startDev` threw
 * @param {number} port - The port it was asked to listen on
 */
export function describeStartError(error: NodeJS.ErrnoException, port: number): string {
  if (error.code === "EADDRINUSE") {
    return `Port ${port} is already in use, so the dev server did not start. Stop whatever is using it, or pick another with --port.`;
  }
  return `The dev server could not start: ${errorMessage(error)}`;
}

/**
 * Start the dev server from its command-line arguments, and say where it is or why it is not.
 *
 * @param {string[]} argv - Raw arguments (process.argv.slice(2))
 * @param {boolean} asCommand - Whether this file is what was run, not something importing it
 * @returns {Promise<DevServerHandle | null>} The listening server, or null when imported. A failed
 *   start ends the process.
 */
export async function runDev(argv: string[], asCommand: boolean): Promise<DevServerHandle | null> {
  if (!asCommand) {
    return null;
  }
  const { port, root } = parseDevArgs(argv);
  try {
    const server = await startDev({ port, root });
    console.log(`Jx dev server running at http://localhost:${server.port} (root: ${root})`);
    return server;
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error(describeStartError(failure, port));
    // The watcher may already be running, which would keep a failed start alive.
    // oxlint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  }
}

// Called on import too, so that a test runs this line.
await runDev(process.argv.slice(2), import.meta.main);
