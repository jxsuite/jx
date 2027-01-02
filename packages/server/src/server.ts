/**
 * @example
 *   import { createDevServer } from "@jxsuite/server";
 *
 *   await createDevServer({
 *   root: import.meta.dir,
 *   builds: [{ entrypoints: ["./src/app.js"], outdir: "./dist", match: /src/, label: "app" }],
 *   });
 *
 *   jxsuite/server — Jx development server
 *
 *   Provides builds, live reload, $src module proxying, timing: "server" function
 *   proxying, and studio filesystem integration as a single createDevServer() call.
 */

import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { buildAll } from "./build.ts";
import { createCollabRegistry } from "./collab.ts";
import { createProjectEventsService } from "./project-events.ts";
import type { ProjectEventsOptions } from "./project-events.ts";
import { PROJECT_EVENTS_PATH } from "@jxsuite/protocol/project-state-frames";
import { createWatcher, injectSSE } from "./watch.ts";
import { invalidateReferenceCache } from "./refactor/find-refs.ts";
import { createFsWatcher } from "./refactor/watcher.ts";
import { handleJxMounts } from "./jx-mounts.ts";
import {
  handleResolve,
  handleServerFunction,
  projectAssetMounts,
  projectMediaType,
  withProjectMediaType,
  projectSiteBase,
} from "./resolve.ts";
import {
  assertAccessible,
  assertCreatableParent,
  getExtensionRegistry,
  handleStudioApi,
  isOwnedProjectDir,
} from "./studio-api.ts";
import {
  containedPath,
  decodeAndNormalizePath,
  originHostGate,
  serveProjectFile,
} from "./net-guard.ts";
import { handleCodeApi } from "./code-api.ts";
import { clearLivePreviewOverlay, setLivePreviewOverlay } from "./live-preview.ts";
import { handleAiApi } from "./ai-api.ts";
import { createProjectServer } from "./project-server.ts";
import type { ProjectServerHandle } from "./project-server.ts";
import { handleImportApi } from "./import-api.ts";
import { isJxnPath } from "@jxsuite/schema/jxn";
import { jxnAsJson } from "@jxsuite/site/serve";
import { serveStoreFile } from "./storage-api.ts";
import { problem } from "./problem.ts";

import { resolveNpmPath, resolveProjectNpmPath } from "./npm-path.ts";

export { resolveNpmPath } from "./npm-path.ts";

/** The watcher options `createDevServer` passes through when `watch` is an object. */
type DevWatchOptions = NonNullable<Parameters<typeof createWatcher>[2]>;

/**
 * Create and start a Jx development server.
 *
 * @param {object} options
 * @param {string} options.root - Project root (absolute or relative)
 * @param {number} [options.port] - Server port. Default is `3000`
 * @param {{
 *   entrypoints: string[];
 *   outdir: string;
 *   match?: Function | RegExp;
 *   label?: string;
 * }[]} [options.builds]
 *   - Bun.build entries with optional match regex
 * @param {boolean | object} [options.watch] - Watch config or false to disable. Default is `true`
 * @param {boolean} [options.studio] - Enable /*_studio/_ endpoints. Default is `true`
 * @param {Function} [options.middleware] - Custom route handler (req, url) => Response|null
 * @returns {Promise<object>} The Bun.serve server object
 */
export async function createDevServer(options: {
  root: string;
  port?: number;
  /**
   * Bind hostname. Defaults to loopback `127.0.0.1` — the primary security control. Binding a
   * non-loopback host (e.g. `0.0.0.0` inside a container) exposes the RCE-capable resolve routes
   * and the filesystem API to the network; only do so behind trusted isolation.
   */
  hostname?: string;
  /**
   * Extra filesystem roots (besides `root`) that `/__studio/activate` may switch to. Studio can
   * activate an external project dir; a root that is neither under `root` nor listed here is
   * refused.
   */
  allowedRoots?: string[];
  builds?: {
    entrypoints: string[];
    outdir: string;
    match?: ((path: string) => boolean) | RegExp;
    label?: string;
  }[];
  watch?: boolean | DevWatchOptions;
  studio?: boolean;
  middleware?: (req: Request, url: URL) => Response | null | Promise<Response | null>;
  /**
   * The directory holding the Studio's `canvas.html` and its `dist/` bundle, which each project's
   * own origin serves the canvas from (specs/server.md §3.5). Defaults to `packages/studio` under
   * `root`; when no `canvas.html` is there, no project origin is handed out and a project's canvas
   * loads from this server's own origin.
   */
  studioDir?: string;
  /** How the project state service runs its host (`project-state.md` §10.2); its defaults otherwise. */
  projectState?: ProjectEventsOptions;
}) {
  const {
    root,
    port = 3000,
    hostname = "127.0.0.1",
    allowedRoots = [],
    builds = [],
    watch = true,
    studio: enableStudio = true,
    middleware,
    projectState,
    studioDir = resolve(root || ".", "packages/studio"),
  } = options;

  if (!root) {
    throw new Error("@jxsuite/server: root is required");
  }
  const absRoot = resolve(root);

  /**
   * Projects created through Studio's New Project modal, which land wherever the user pointed the
   * Location field — normally outside `absRoot`. Remembering them lets the very next
   * `/__studio/activate` open what was just created without widening the filesystem API to
   * arbitrary directories.
   */
  const createdRoots: string[] = [];

  // ─── Build pipeline ─────────────────────────────────────────────────────────

  if (builds.length > 0) {
    await buildAll(builds);
  }

  // Active studio project root (set via /__studio/activate, used for static file fallback)
  let activeProjectRoot: string | null = null;
  let activeProjectWatcher: ReturnType<typeof createFsWatcher> | null = null;

  /** The active project as the Studio that activated it spells it, which its `fs` filter compares. */
  let activeProjectSpelling = "";

  /**
   * A root-relative path inside the active project, as that project's Studio looks for it.
   *
   * Studio keeps and activates a project by whatever it was opened with, usually an absolute path,
   * and drops an `fs` event that does not start with it. The root watcher's own paths are relative
   * to the server root, so read as they stand they reach no Studio holding an absolute root.
   */
  const spelledForStudio = (path: string): string => {
    if (activeProjectRoot === null) {
      return path;
    }
    const inside = relative(activeProjectRoot, resolve(absRoot, path)).replaceAll("\\", "/");
    const outside = inside === "" || inside === ".." || inside.startsWith("../");
    return outside || isAbsolute(inside) ? path : `${activeProjectSpelling}/${inside}`;
  };

  // ─── File watcher + SSE ─────────────────────────────────────────────────────

  let handleSSE = null;
  let rootWatcher: ReturnType<typeof createWatcher> | null = null;
  let fsWatcher: ReturnType<typeof createWatcher>["watcher"] | null = null;
  if (watch !== false) {
    const watchOpts = watch === true ? {} : watch;
    rootWatcher = createWatcher(absRoot, builds, { eventPath: spelledForStudio, ...watchOpts });
    ({ handleSSE } = rootWatcher);
    fsWatcher = rootWatcher.watcher;
  }

  // Bundle cache for npm packages (bare specifier → bundled JS)
  const bundleCache = new Map<string, string>();

  // Dev-server cache policy: always revalidate. Without any Cache-Control the browser HEURISTICALLY
  // Caches responses (there are no validators either), so a plain reload can serve a stale
  // Studio.js/canvas bundle — which shows up as half-updated UI after a rebuild (the iframe assets
  // Are query-cache-busted per mount, the parent bundle is not).
  const NO_CACHE = { "Cache-Control": "no-cache" };
  /*
   * The type a format the active project enables declares for the extension comes first
   * (extensions.md §7). Then the two corrections Jx makes to `Bun.file`'s inference: `.md` comes
   * back as bare `text/markdown` with no `variant`, and `.yaml` as `text/yaml`, the spelling RFC
   * 9512 §5 asks implementations to stop using. Everything else keeps Bun's inference.
   */
  const fileResponse = async (file: ReturnType<typeof Bun.file>) => {
    if (file.name !== undefined && isJxnPath(file.name)) {
      /* The canvas runtime fetches a `$ref` and reads it as JSON, as a site origin answers it
         (`@jxsuite/site` `serve.ts`); Studio reads a file's text through `/__studio/file`. */
      return jxnAsJson(await file.bytes(), file.name, (type) => ({
        ...NO_CACHE,
        "Content-Type": type,
      }));
    }
    const corrected = await projectMediaType(activeProjectRoot ?? absRoot, file.name ?? "");
    return new Response(file, {
      headers: corrected === null ? NO_CACHE : { ...NO_CACHE, "Content-Type": corrected },
    });
  };

  /**
   * Watch the project being activated, when the server's own watcher cannot see it.
   *
   * `allowedRoots` and a project of the account's own can both lie outside the server root, and a
   * project in a folder the root watcher ignores (`.cache`, `dist`) is below it and just as unseen.
   * The usage cache is invalidated by the filesystem and the Files panel is kept current by it, so
   * a project nothing watches would answer from its first sweep and show its first listing for the
   * rest of the session. `createFsWatcher` drops the project's usage answers itself, and its events
   * reach Studio over the same stream as the root watcher's, under the prefix that Studio filters
   * on.
   *
   * Dropped here as well, since the project may have changed while it was not the active one.
   */
  async function watchActiveProject(next: string | null): Promise<void> {
    await activeProjectWatcher?.close();
    activeProjectWatcher = null;
    if (next === null || rootWatcher === null) {
      return;
    }
    invalidateReferenceCache(next);
    const { broadcastEvent, sees } = rootWatcher;
    if (containedPath(next, absRoot) === null || !sees(next)) {
      activeProjectWatcher = createFsWatcher(next, (events) => {
        broadcastEvent("fs", {
          events: events.map((event) => ({
            ...event,
            path: `${activeProjectSpelling}/${event.path}`,
          })),
        });
      });
    }
  }

  // ─── Project origins (specs/server.md §3.5) ─────────────────────────────────

  /**
   * One loopback origin per activated project root, keyed by the normalized root and kept for the
   * life of the server (the live preview's lifetime rule). Each is the desktop's project server,
   * bound to one root and gated by a token of its own, so a request on it can only mean that
   * project, whatever another tab activated last.
   */
  const projectOrigins = new Map<string, Promise<ProjectServerHandle>>();

  /** The project's origin and the canvas document URL on it; null when there is no Studio to serve. */
  async function canvasUrlFor(projectRoot: string, host: string): Promise<string | null> {
    if (!(await Bun.file(join(studioDir, "canvas.html")).exists())) {
      return null;
    }
    let origin = projectOrigins.get(projectRoot);
    if (origin === undefined) {
      origin = createProjectServer({
        hostname,
        port: 0,
        resolveSession: () => ({ handlers: {}, projectRoot }),
        studioDir,
      });
      projectOrigins.set(projectRoot, origin);
    }
    const handle = await origin;
    // `URL.hostname` already brackets an IPv6 literal.
    return `http://${host}:${handle.server.port}/__studio__/canvas.html?rpcToken=${encodeURIComponent(handle.rpcToken)}`;
  }

  // ─── Project state (/__studio/project/events) ───────────────────────────────

  /* The active project's host (`project-state.md` §10.2): it serves `activeProjectRoot ?? absRoot`,
     the root every other route resolves against, and starts only when a request needs it. */
  const projectEvents = createProjectEventsService({
    publish: setLivePreviewOverlay,
    registryFor: getExtensionRegistry,
    unpublish: clearLivePreviewOverlay,
    ...projectState,
  });
  await projectEvents.activate(absRoot);

  // ─── Realtime co-editing (/__studio/collab) ─────────────────────────────────

  // Created unconditionally (it is inert until an upgrade) so Bun.serve always has real
  // Websocket handlers; the route below is what gates the capability on enableStudio.
  const collabRegistry = createCollabRegistry({
    absRoot,
    activeProjectRoot: () => activeProjectRoot,
    projectEvents,
  });
  if (enableStudio && fsWatcher) {
    fsWatcher.on("change", (changedPath: string) => {
      collabRegistry.handleExternalChange(resolve(absRoot, changedPath));
    });
  }

  // ─── HTTP server ────────────────────────────────────────────────────────────

  const server = Bun.serve({
    async fetch(req, bunServer) {
      const url = new URL(req.url);
      // Decode the pathname ONCE and reject over-encoded traversal (%252e → %2e). Single-encoded
      // ".." is caught later by realpath containment on the static path.
      const decoded = decodeAndNormalizePath(url);
      if ("reject" in decoded) {
        return decoded.reject;
      }
      // Keep the un-collapsed decoded path: the static branch detects a POSIX-absolute "//abs" prefix.
      let { path } = decoded;

      /*
       * A subpath deployment's base, stripped once at the edge (site-architecture.md §5).
       *
       * A project whose `url` carries a path is SERVED from that path, and a build emits every URL
       * under it — so a preview that only answered the bare path would exercise URLs the deployed
       * site never uses, which is the class of bug that is only found in production. Stripping
       * rather than moving the dev root means both spellings work: `localhost:3000/` is unchanged,
       * and `localhost:3000/m/my-site/assets/x.js` resolves to the same file.
       *
       * `url` is mutated too, because everything downstream routes on it — the extension mounts
       * match `url.pathname` against their own basePath, which is declared bare.
       */
      const siteBase = await projectSiteBase(activeProjectRoot ?? absRoot);
      if (siteBase !== "" && (path === siteBase || path.startsWith(`${siteBase}/`))) {
        path = path.slice(siteBase.length) || "/";
        url.pathname = url.pathname.slice(siteBase.length) || "/";
      }

      if (path.endsWith("/")) {
        path += "index.html";
      } else if (path === "") {
        path = "/index.html";
      }

      // SSE live reload
      if (handleSSE && path === "/__reload") {
        return handleSSE(req);
      }

      /*
       * The RCE-capable resolve routes, the extension mounts, and the studio API are gated by a
       * loopback Origin/Host check: the browser Studio and the served site are same-origin (they
       * send a loopback Origin on cross-origin POSTs), while a malicious external page is rejected.
       * The loopback bind is the primary control; this defeats CSRF + DNS-rebinding on top of it.
       */
      const isPrivileged =
        path === "/__jx_resolve__" ||
        path === "/__jx_server__" ||
        path.startsWith("/_jx/") ||
        (enableStudio && path.startsWith("/__studio/"));
      if (isPrivileged) {
        const gate = originHostGate(req);
        if (gate) {
          return gate;
        }
      }

      /* $prototype + $src proxy. The runtime's door is `/__jx_resolve__`; `/__studio/resolve` is the
         same pipeline at the protocol's path (`STUDIO_ROUTES.resolveClass`), which a session
         gateway serves under its own base as `/resolve`. Both are privileged above. */
      if (
        (path === "/__jx_resolve__" || (enableStudio && path === "/__studio/resolve")) &&
        req.method === "POST"
      ) {
        return handleResolve(req, absRoot, activeProjectRoot);
      }

      /* Timing: "server" function proxy. Its `env` carries the active project's `.dev.vars`, as the
         extension mounts' does below, and a module under that project imports even when it sits
         outside absRoot, as the static lanes below serve it. */
      if (path === "/__jx_server__" && req.method === "POST") {
        return handleServerFunction(req, absRoot, activeProjectRoot ?? absRoot);
      }

      // Extension server mounts (/_jx/data etc.) — registry-driven, same wire contract as the
      // Generated site worker (specs/extensions.md §11).
      if (path.startsWith("/_jx/")) {
        const mountRes = await handleJxMounts(req, url, activeProjectRoot ?? absRoot);
        if (mountRes) {
          return mountRes;
        }
      }

      // Studio filesystem API
      if (enableStudio && path.startsWith("/__studio/")) {
        // Realtime co-editing: WebSocket upgrade or capability probe
        if (path === "/__studio/collab") {
          return collabRegistry.handleRequest(req, {
            upgrade: (upgradeReq, { data, headers }) =>
              headers === undefined
                ? bunServer.upgrade(upgradeReq, { data })
                : bunServer.upgrade(upgradeReq, { data, headers: { ...headers } }),
          });
        }

        // The project state stream (`project-state.md` §3.2), separate from /__reload.
        if (path === PROJECT_EVENTS_PATH && req.method === "GET") {
          return projectEvents.handleEvents(req, url, (named) => resolve(absRoot, named));
        }

        // Activate project — tells the server which project root to use for static file fallback.
        // Contain the requested root: it must be under absRoot, an explicitly allowed root, a
        // Project this server just created, or an existing project of the account's own
        // (`isOwnedProjectDir`), so a hostile activate cannot widen the filesystem API to arbitrary
        // Directories.
        if (path === "/__studio/activate" && req.method === "POST") {
          /* SAFETY: trust boundary. The body parsed as JSON, and this route's caller is Studio's
             project activation, which posts `{ root }` with a path or nothing. A body of another
             shape throws in this handler (resolve() refuses a non-string root, and a `null` body
             has no members), which Bun answers with a 500, as it always has. */
          const body = (await req.json()) as { root?: string };
          const raw = body.root || null;
          if (!raw) {
            activeProjectRoot = null;
            await watchActiveProject(null);
            await projectEvents.activate(absRoot);
            return Response.json({ ok: true, root: null });
          }
          const requested = resolve(absRoot, raw);
          const permitted =
            containedPath(requested, absRoot) !== null ||
            allowedRoots.some((allowed) => containedPath(requested, resolve(allowed)) !== null) ||
            createdRoots.some((created) => containedPath(requested, created) !== null) ||
            isOwnedProjectDir(requested);
          if (!permitted) {
            // `ok: false` rides along as an extension member: the Studio client branches on it,
            // And RFC 9457 §3.2 exists precisely so a problem can carry what a type documents.
            return problem("forbidden", "root not permitted", { ok: false });
          }
          activeProjectSpelling = raw.replaceAll("\\", "/").replace(/\/+$/, "");
          if (requested !== activeProjectRoot) {
            await watchActiveProject(requested);
          }
          activeProjectRoot = requested;
          // The project state of the one before keeps its streams; the collaboration rooms move (§10.2, §11.3).
          await projectEvents.activate(requested);
          return Response.json({
            canvasUrl: await canvasUrlFor(requested, url.hostname),
            ok: true,
            root: activeProjectRoot,
          });
        }

        // AI proxy endpoints (/__studio/ai/chat, /__studio/ai/models)
        const aiRes = await handleAiApi(req, url);
        if (aiRes) {
          return aiRes;
        }

        // AI-guided site import (/__studio/import-site) — NDJSON progress stream. An ABSOLUTE
        // Directory is a destination the user chose in the New Project modal, so it is vetted the
        // Same way a create is (specs/server.md §4.2). A RELATIVE one predates that field and stays
        // Contained to the server root — resolving it there and then widening the check to the
        // Creatable roots would let "../escape" out.
        const importRes = await handleImportApi(req, url, {
          resolveDest: (dir) => {
            if (isAbsolute(dir)) {
              assertCreatableParent(dirname(dir), absRoot, allowedRoots);
              createdRoots.push(dir);
              return dir;
            }
            const dest = resolve(absRoot, dir);
            assertAccessible(dest, absRoot, activeProjectRoot);
            return dest;
          },
          toRoot: (dest) =>
            containedPath(dest, absRoot) === null
              ? dest
              : relative(absRoot, dest).replaceAll("\\", "/"),
        });
        if (importRes) {
          return importRes;
        }

        const codeRes = await handleCodeApi(req, url);
        if (codeRes) {
          return codeRes;
        }

        const res = await handleStudioApi(req, url, absRoot, activeProjectRoot, {
          allowedRoots,
          onFileMoved: (absPath) => collabRegistry.handleExternalChange(absPath),
          onProjectCreated: (created) => createdRoots.push(created),
          projectEvents,
        });
        if (res) {
          return res;
        }
      }

      // Custom middleware
      if (middleware) {
        const res = await middleware(req, url);
        if (res) {
          return res;
        }
      }

      // Static files. Every candidate is contained (lexical + realpath) against its root, so an
      // Encoded "../" traversal that survived URL normalization cannot escape to arbitrary files.

      // If the URL path is an absolute filesystem path under the active project, serve directly.
      // A POSIX absolute path arrives as "//abs/path"; a Windows one as "/C:/dir/file" (leading
      // Slash + forward slashes), so drop the slash before the drive letter. Compare with
      // Separators normalised, since activeProjectRoot is OS-native (backslashes on Windows).
      const fsPath = path.startsWith("//") ? path.slice(1) : path.replace(/^\/([A-Za-z]:)/, "$1");
      const normSep = (p: string) => p.replaceAll("\\", "/");
      if (activeProjectRoot && normSep(fsPath).startsWith(normSep(activeProjectRoot))) {
        const safe = containedPath(fsPath, activeProjectRoot);
        if (safe) {
          const file = Bun.file(safe);
          if (await file.exists()) {
            return fileResponse(file);
          }
        }
      }

      // Extension asset mounts (§8.5) publish directories that may sit outside the project root,
      // Such as an external content source's co-located images. They resolve here exactly as they
      // Will once the site is built, so dev and production render the same URLs.
      if (activeProjectRoot) {
        const storeRes = await serveStoreFile(url, activeProjectRoot);
        if (storeRes) {
          return storeRes;
        }
        const mountRes = await serveProjectFile(
          path,
          activeProjectRoot,
          await projectAssetMounts(activeProjectRoot),
        );
        if (mountRes) {
          // Carry the resolved response's own headers over. Re-wrapping just the BODY discards the
          // Content-Type Bun inferred from the file, and a JavaScript file that arrives without one
          // Is refused outright by strict MIME checking the moment a page loads it as a MODULE — so
          // A previewed site kept its styles (link elements sniff) and silently lost its scripts.
          const headers = new Headers(mountRes.headers);
          for (const [name, value] of Object.entries(NO_CACHE)) {
            headers.set(name, value);
          }
          // The status too: a `.jxn` that does not parse answers 422 with its reason.
          return withProjectMediaType(
            new Response(mountRes.body, { headers, status: mountRes.status }),
            activeProjectRoot,
            path,
          );
        }
      }

      const rootSafe = containedPath(resolve(absRoot, `.${path}`), absRoot);
      const file = rootSafe ? Bun.file(rootSafe) : null;
      if (!file || !(await file.exists())) {
        // Try resolving relative to active studio project root
        if (activeProjectRoot) {
          const projectSafe = containedPath(
            resolve(activeProjectRoot, `.${path}`),
            activeProjectRoot,
          );
          if (projectSafe) {
            const projectFile = Bun.file(projectSafe);
            if (await projectFile.exists()) {
              return fileResponse(projectFile);
            }
          }
          // Mirror production: public/ contents are served at root
          const publicSafe = containedPath(
            resolve(activeProjectRoot, "public", `.${path}`),
            activeProjectRoot,
          );
          if (publicSafe) {
            const publicFile = Bun.file(publicSafe);
            if (await publicFile.exists()) {
              return fileResponse(publicFile);
            }
          }
        }

        // Resolve npm-style bare specifiers via node_modules.
        // Bundle on-demand so internal bare specifiers (e.g. lit/...) resolve.
        /* The open project's own packages first: it pins the versions its pages are built with,
           and a project outside the served root has no other way to reach them. */
        const resolved =
          (activeProjectRoot ? resolveProjectNpmPath(activeProjectRoot, path) : null) ??
          resolveNpmPath(absRoot, path);
        if (resolved) {
          const cacheKey = resolved;
          if (!bundleCache.has(cacheKey)) {
            try {
              const result = await Bun.build({
                entrypoints: [resolved],
                format: "esm",
                minify: false,
              });
              if (result.success && result.outputs.length > 0) {
                bundleCache.set(cacheKey, await result.outputs[0]!.text());
              }
            } catch (error) {
              console.error("Bundle failed for", resolved, error);
            }
          }
          const bundled = bundleCache.get(cacheKey);
          if (bundled) {
            return new Response(bundled, {
              headers: {
                ...NO_CACHE,
                "Content-Type": "application/javascript; charset=utf-8",
              },
            });
          }
        }
        /* The project's BUILT SITE is deliberately NOT served here, at any position in this chain.
           This server's URL space means the project's SOURCES — that is what the canvas reads —
           and a built page addresses the same paths meaning its own output
           (a `/components/<name>.js` is a `$src` module here and the custom element there). Filling
           404s from the output looked like it worked and handed the reader whichever of the two
           happened to be missing. `site-preview.ts` gives the built site its own origin instead,
           where every path has exactly one meaning. */
        return problem("notFound", "Not found");
      }

      // Inject the live-reload script into served HTML — but NOT into the Studio editor.
      // Studio manages its own state (open tabs, undo history, chat) and refreshes edited
      // Files in-place; a blanket location.reload() would destroy that, e.g. when the AI
      // Assistant writes a file matching a build glob inside the watched root.
      if (handleSSE && path.endsWith(".html") && !path.startsWith("/packages/studio/")) {
        const html = await file.text();
        return new Response(injectSSE(html), {
          headers: { ...NO_CACHE, "Content-Type": "text/html; charset=utf-8" },
        });
      }

      return fileResponse(file);
    },

    hostname,
    port,
    // Keep SSE connections alive — heartbeats are every 15 s, and AI streaming can take
    // 30+ s. The default 10 s idleTimeout kills them prematurely.
    idleTimeout: 120,
    websocket: collabRegistry.websocket,
  });

  /* Stopping the server stops the project's host too: its watcher and git monitor would otherwise
     outlive the server that started them, and its open streams would never end. */
  const stopServer = server.stop.bind(server);
  server.stop = async (closeActiveConnections?: boolean) => {
    await projectEvents.close();
    for (const origin of projectOrigins.values()) {
      const handle = await origin;
      handle.stop();
    }
    projectOrigins.clear();
    return stopServer(closeActiveConnections);
  };

  console.log(`\n@jxsuite/server listening on http://${hostname}:${server.port}`);

  return server;
}
