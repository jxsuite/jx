/**
 * Preview server — `jx preview` serves an already-built dist/ directory.
 *
 * Dependency-free node:http static server, so the Node-run `jx` bin needs neither Bun nor the
 * dev-server package. Maps directory URLs to index.html (the build's trailingSlash output),
 * redirecting to the trailing-slash spelling so a page's relative URLs resolve beside it, serves
 * `<route>.html` for a flat build, and falls back to <dist>/404.html when present.
 *
 * @module preview-server
 */

import { createServer } from "node:http";
import type { Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { mediaTypeForPath } from "@jxsuite/schema/media-type";
import type { DeclaredMediaTypes } from "@jxsuite/schema/media-type";
import { parseProjectSource } from "@jxsuite/schema/project-file";
import { projectFileStamp } from "@jxsuite/schema/project-file/node";
import { buildProjectExtensionRegistry } from "./format-host.ts";

/*
 * The extensions this server can be asked for. `mediaTypeForPath` answers first (an enabled
 * format's declaration, then the core table's registered spellings: `.md` with the `variant` that
 * says which markdown it is, `.yaml`/`.yml` as `application/yaml`), so this table never repeats
 * them. Everything here is this table's own, because a shared table for `image/png` would be a
 * second source of truth for something no standard is ambiguous about.
 */
const MIME_TYPES = new Map(
  Object.entries({
    ".avif": "image/avif",
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".xml": "application/xml; charset=utf-8",
  }),
);

/**
 * Resolve a request pathname to a file inside distDir, or null. Directory URLs (with or without a
 * trailing slash) map to their index.html and an extensionless route to `<route>.html`; traversal
 * outside distDir is rejected.
 *
 * @param {string} distDir - Absolute dist directory
 * @param {string} pathname - Decoded URL pathname
 * @returns {string | null} Absolute file path to serve, or null
 */
export function resolvePreviewFile(distDir: string, pathname: string): string | null {
  const safe = normalize(pathname).replaceAll("\\", "/");
  const candidate = resolve(distDir, `.${safe.startsWith("/") ? safe : `/${safe}`}`);
  if (candidate !== distDir && !candidate.startsWith(distDir + sep)) {
    return null;
  }
  if (existsSync(candidate) && !statSync(candidate).isDirectory()) {
    return candidate;
  }
  const index = join(candidate, "index.html");
  if (existsSync(index)) {
    return index;
  }
  // A flat build (`trailingSlash: "never"`) writes `<route>.html` beside its siblings.
  // Excluded is `<dir>/index`, which would serve the directory's own page at the wrong URL:
  // Its relative module path would not resolve.
  const flat = `${candidate}.html`;
  const nestedIndex = basename(candidate) === "index" && dirname(candidate) !== distDir;
  const isRoute = candidate !== distDir && !pathname.endsWith("/") && !nestedIndex;
  return isRoute && existsSync(flat) ? flat : null;
}

/** The path a request names, or null when its percent-encoding does not decode. */
function decodePathname(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/**
 * Where to send a directory index asked for without its trailing slash, or null. A page's relative
 * URLs (its `./app.js`) resolve beside it only under the slash. The answer is relative, so a base
 * path a proxy or the dev server stripped is kept.
 *
 * @param {URL} url - The request URL
 * @param {string} filePath - The file it resolved to
 */
export function directoryRedirect(url: URL, filePath: string): string | null {
  const last = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  // Only a directory's own index: `/index` also resolves to an `index.html`, by the flat fallback.
  if (
    basename(filePath) !== "index.html" ||
    basename(dirname(filePath)) !== decodeURIComponent(last)
  ) {
    return null;
  }
  return `./${last}/${url.search}`;
}

/**
 * The project's enabled formats, built once for the server's lifetime (`dist/` is fixed output, so
 * a changed `extensions` list needs a rebuild anyway). Null with no project file, and null with one
 * warning when the registry cannot build: a preview that refuses to start over a broken extension
 * helps nobody.
 */
async function previewFormats(projectRoot: string): Promise<DeclaredMediaTypes | null> {
  const stamp = projectFileStamp(projectRoot);
  if (!stamp) {
    return null;
  }
  try {
    const config = parseProjectSource(readFileSync(stamp.path, "utf8"), stamp.path);
    const registry = await buildProjectExtensionRegistry(projectRoot, config);
    return registry.formats;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`jx preview: ${reason}; files are typed by the core table`);
    return null;
  }
}

/**
 * Start the preview server on the given port (0 picks a free port).
 *
 * @param {string} distDir - Absolute path to the built dist directory
 * @param {number} port - Port to listen on
 * @param {string} [projectRoot] - The project, whose enabled formats type the files they claim
 * @returns {Server} The listening node:http server
 */
export function startPreviewServer(distDir: string, port: number, projectRoot?: string): Server {
  const dist = resolve(distDir);
  const formats = projectRoot === undefined ? Promise.resolve(null) : previewFormats(projectRoot);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodePathname(url.pathname);
    if (pathname === null) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }
    const filePath = resolvePreviewFile(dist, pathname);

    const location = filePath && directoryRedirect(url, filePath);
    if (location) {
      res.writeHead(307, { Location: location });
      res.end();
      return;
    }

    if (filePath) {
      res.writeHead(200, {
        "Content-Type":
          mediaTypeForPath(filePath, await formats) ??
          MIME_TYPES.get(extname(filePath).toLowerCase()) ??
          "application/octet-stream",
      });
      res.end(readFileSync(filePath));
      return;
    }

    const notFound = join(dist, "404.html");
    if (existsSync(notFound)) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end(readFileSync(notFound));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
  if (port > 65_535) {
    console.error(`${port} is not a port number. Pick one from 0 to 65535 with --port.`);
    // A CLI message and no stack: `jx preview` has nothing to do without a port.
    // oxlint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  }
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(
      error.code === "EADDRINUSE"
        ? `Port ${port} is already in use, so the preview did not start. Stop whatever is using it, or pick another with --port.`
        : `The preview could not start: ${error.message}`,
    );
    process.exitCode = 1;
  });
  server.listen(port);
  return server;
}
