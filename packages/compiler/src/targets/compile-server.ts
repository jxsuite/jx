/**
 * Compile-server.js — the site worker
 *
 * Emits the one Hono worker a site deploys beside its static output: every `timing: "server"` entry
 * the build collected as a `POST /_jx/server/<export>` route, the extension server mounts, and the
 * adapter's fallthrough to static assets (compiler.md §6.3).
 */

import { fileURLToPath } from "node:url";
import { withBase } from "@jxsuite/schema/asset-paths";
import { localeNegotiationMiddleware } from "../site/locale-negotiation.ts";
import type { ResolvedI18n } from "../site/i18n.ts";
import type { JxDocumentValue } from "@jxsuite/schema/types";
import type { SiteServerEntry } from "../site/server-request.ts";

/**
 * Where the worker imports the server `Request` runner from: the compiler's own module, by path, so
 * a project needs no dependency for it (spec.md §11.3). Resolved through the package's own export,
 * which names the same file whether the compiler runs from source or from its bundle.
 */
export function serverRequestModule(): string {
  return fileURLToPath(import.meta.resolve("@jxsuite/compiler/server-request")).replaceAll(
    "\\",
    "/",
  );
}

/**
 * The route prefix the site worker registers its server functions under, and a compiled page or
 * component posts to: the deployment base (site-architecture.md §14.7) in front of `baseUrl`.
 *
 * One function builds it for both sides. The worker IS the origin, so a route left at the bare path
 * never matches on a site served from a subfolder, and no pass rewrites a module after it is
 * compiled, so the caller has to be given the same prefix when the module is.
 *
 * @param {string} base - The deployment base, `""` for a site at an origin root
 * @param {string} [baseUrl] - Route prefix before the base is applied, `"/_jx/server"` by default
 * @returns {string}
 */
export function serverRoutePrefix(base: string, baseUrl = "/_jx/server"): string {
  return withBase(base, baseUrl);
}

/**
 * One extension server mount to emit into the generated worker (specs/extensions.md §11). The
 * module is imported statically (Workers cannot dynamic-import), the options are inlined JSON
 * (identifiers only — never secrets), and every mount shares one context object, called in
 * ascending `order`.
 */
export interface SiteMountSpec {
  /** Export name of the mount class (the descriptor title, e.g. "Data"). */
  className: string;
  /** Bare module specifier the worker imports (`server.module`). */
  module: string;
  /** Route subtree the mount owns (`server.basePath`). */
  basePath: string;
  /** Mount order (`server.order`, ascending). */
  order: number;
  /**
   * JSON-inlined mount options (project sections manifest etc.): project.json data, so document
   * values, and a cleared (`undefined`) member is dropped by the `JSON.stringify` that inlines it.
   */
  options: Record<string, JxDocumentValue | undefined>;
}

/** A connector provider class the worker imports and hands to mounts via `options.connectors`. */
export interface SiteConnectorSpec {
  /** The `connector.provider` id (options.connectors key). */
  provider: string;
  /** Export name of the provider implementation (the descriptor title). */
  className: string;
  /** Bare module specifier (`connector.module`). */
  module: string;
}

/**
 * Generate a bundled Hono server entry from pre-collected server entries across an entire site.
 * Used when `build.adapter` is set in project.json. Returns null if no entries or mounts are
 * provided.
 *
 * @param {SiteServerEntry[]} entries - Resolved server entries: module exports, and server
 *   `Request`s the worker inlines
 * @param {object} [opts]
 * @param {string} [opts.baseUrl] - Base path for server endpoints. Default is `'/_jx/server'`
 * @param {string | null} [opts.adapter] - Deployment adapter: `"cloudflare-workers"`,
 *   `"cloudflare-pages"`, `"node"`, `"bun"`
 * @param {SiteMountSpec[]} [opts.mounts] - Extension server mounts, already sorted by order
 * @param {SiteConnectorSpec[]} [opts.connectors] - Connector classes used by the mounts
 * @param {ResolvedI18n | null} [opts.i18n] - Locale routing; drives the root negotiation
 *   middleware, registered at `base`
 * @returns {string | null} Complete worker/server source string, or null
 */
export function compileSiteServer(
  entries: SiteServerEntry[],
  opts: {
    baseUrl?: string;
    adapter?: string | null;
    mounts?: SiteMountSpec[];
    connectors?: SiteConnectorSpec[];
    i18n?: ResolvedI18n | null;
    base?: string;
  } = {},
) {
  const { adapter = null, mounts = [], connectors = [], i18n = null, base = "" } = opts;
  /*
   * Routes are registered under the deployment base (`site/base-path.ts`), because the worker IS
   * the origin: the request it sees is the one the visitor's browser sent, and on a site served
   * from `/m/my-site/` that path carries the prefix. A route left at the bare path would simply
   * never match — the 404 nobody attributes to a config value.
   *
   * The dev server takes the opposite approach and strips the base at the edge (`server.ts`), so
   * everything behind it routes on the bare path. Each is internally consistent: production serves
   * exactly one URL space, while `jx dev` deliberately answers both.
   */
  const baseUrl = serverRoutePrefix(base, opts.baseUrl);
  if (entries.length === 0 && mounts.length === 0 && !adapter) {
    return null;
  }

  const moduleImports = entries.flatMap(({ exportName, src, request }) =>
    request ? [] : [`import { ${exportName} } from '${src}'`],
  );
  // A server Request is its definition, inlined: the worker sends it with `env` (spec.md §11.3).
  const requestRunners = entries.flatMap(({ exportName, request }) =>
    request
      ? [
          `const ${exportName} = (args, env) => jxRunServerRequest(${JSON.stringify(request)}, args, env)`,
        ]
      : [],
  );
  const imports = [
    ...moduleImports,
    ...(requestRunners.length > 0
      ? [
          `import { runServerRequest as jxRunServerRequest } from ${JSON.stringify(serverRequestModule())}`,
        ]
      : []),
    ...requestRunners,
  ].join("\n");

  const mountBlock = buildMountBlock(mounts, connectors, entries);

  const routes = entries
    .map(({ exportName, request }) => buildRoute(exportName, baseUrl, request !== undefined))
    .join("\n");

  // Workers static assets and Pages advanced mode (_worker.js) both route every request
  // Through the worker — unmatched paths must fall through to the ASSETS binding.
  const adapterBlock =
    adapter === "cloudflare-workers" || adapter === "cloudflare-pages"
      ? "\napp.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))\n"
      : "\n";

  /*
   * Negotiation is middleware and it is registered FIRST, before any route and before the ASSETS
   * fallthrough. It has to be: on `/` it either redirects or hands the request straight back to
   * whatever would have served it, and it cannot do the second from behind a terminal handler.
   */
  const localeBlock = localeNegotiationMiddleware(i18n, base);

  const gateBlock =
    entries.length === 0 && mounts.length === 0 ? "" : buildRequestGate(base, baseUrl);

  return `// Generated by @jxsuite/compiler — do not edit manually
import { Hono } from 'hono'
${imports}${mountBlock.imports}

const app = new Hono()
${localeBlock}${gateBlock}${mountBlock.routes}${routes}
${adapterBlock}
export default app
`;
}

/**
 * Emit the extension-mount section: static imports, one shared ctx, ordered `mount()` calls at
 * module init (top-level await), and `app.all('<basePath>/*', …)` wrappers registered BEFORE the
 * /_jx/server routes and the ASSETS fallthrough.
 *
 * @param {SiteMountSpec[]} mounts
 * @param {SiteConnectorSpec[]} connectors
 * @param {readonly SiteServerEntry[]} [entries] - The server entries, each published as an action
 *   under the keys of the state entries it serves, before any mount (extensions.md §11)
 * @returns {{ imports: string; routes: string }}
 */
function buildMountBlock(
  mounts: SiteMountSpec[],
  connectors: SiteConnectorSpec[],
  entries: readonly SiteServerEntry[] = [],
) {
  if (mounts.length === 0) {
    return { imports: "", routes: "" };
  }
  const ordered = mounts.toSorted((a, b) => a.order - b.order);

  const importLines: string[] = [];
  for (const mount of ordered) {
    importLines.push(`import { ${mount.className} } from '${mount.module}'`);
  }
  for (const connector of connectors) {
    importLines.push(`import { ${connector.className} } from '${connector.module}'`);
  }

  const lines: string[] = [
    "// Extension server mounts (specs/extensions.md §11): one shared ctx, mounted in order.",
    "const jxCtx = {}",
    ...actionLines(entries),
    `const jxConnectors = { ${connectors
      .map((c) => `${JSON.stringify(c.provider)}: ${c.className}`)
      .join(", ")} }`,
  ];
  for (const [index, mount] of ordered.entries()) {
    const optionsJson = JSON.stringify(mount.options);
    lines.push(
      `const jxMount${index} = await ${mount.className}.mount({ ...${optionsJson}, connectors: jxConnectors }, jxCtx)`,
      `app.all('${mount.basePath}/*', (c) => jxMount${index}(c.req.raw, c.env))`,
      `app.all('${mount.basePath}', (c) => jxMount${index}(c.req.raw, c.env))`,
    );
  }

  return { imports: `\n${importLines.join("\n")}`, routes: `${lines.join("\n")}\n` };
}

/** Publish each server entry on the shared context under its state keys, for mounts to run. */
function actionLines(entries: readonly SiteServerEntry[]): string[] {
  const pairs = entries.flatMap(({ exportName, stateKeys = [] }) =>
    stateKeys.map(
      (key) => `[${JSON.stringify(key)}, async (args, env) => { await ${exportName}(args, env) }]`,
    ),
  );
  return pairs.length === 0 ? [] : [`jxCtx.actions = new Map([${pairs.join(", ")}])`];
}

/** The subtree every extension mount lives under (`extension-registry.ts` enforces it). */
const JX_ROUTE_ROOT = "/_jx";

/**
 * Emit the request gate: middleware in front of every server function and extension mount
 * (compiler.md §6.4), registered before them so a refused request never reaches a handler.
 *
 * It reads Fetch Metadata the way the dev server's gate does (`packages/server/src/net-guard.ts`),
 * with one difference: a navigation is let through whatever its method, because an identity
 * provider answering with `response_mode=form_post` is a cross-site POST navigation to the auth
 * mount. A form a hostile page submits arrives the same way, and is refused one layer down: every
 * route that takes a body requires `application/json`, which no HTML form can send.
 *
 * @param {string} base - The deployment base
 * @param {string} baseUrl - The server-function prefix, already under the base
 * @returns {string}
 */
function buildRequestGate(base: string, baseUrl: string): string {
  const root = withBase(base, JX_ROUTE_ROOT);
  const prefixes = baseUrl === root || baseUrl.startsWith(`${root}/`) ? [root] : [root, baseUrl];
  const uses = prefixes.map((prefix) => `app.use('${prefix}/*', jxGate)`).join("\n");
  return `// Request gate (specs/compiler.md §6.4): another site may link here, never call here.
const jxGate = async (c, next) => {
  const site = c.req.header('sec-fetch-site')
  const foreign = site !== undefined && site !== 'same-origin' && site !== 'none'
  if (foreign && c.req.header('sec-fetch-mode') !== 'navigate') {
    return c.json({ ok: false, error: 'Cross-site request refused' }, 403, {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
  }
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Cross-Origin-Resource-Policy', 'same-origin')
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
}
${uses}
`;
}

/**
 * One `POST` route. A server `Request` that its upstream refused answers 502 `Upstream error`, with
 * the cause in the worker's log only, as a function's failure answers 500 `Server error`.
 *
 * @param {string} exportName - The function, and the route's last segment
 * @param {string} baseUrl - The server-function prefix
 * @param {boolean} [isRequest] - Whether it is a server `Request`
 */
function buildRoute(exportName: string, baseUrl: string, isRequest = false) {
  const failure = isRequest
    ? `const status = e?.status === 502 ? 502 : 500
    console.error('jx: server request ${exportName} failed:', e)
    return c.json({ ok: false, error: status === 502 ? 'Upstream error' : 'Server error' }, status)`
    : `console.error('jx: server function ${exportName} threw:', e)
    return c.json({ ok: false, error: 'Server error' }, 500)`;
  return `
app.post('${baseUrl}/${exportName}', async (c) => {
  if (!/^application\\/([\\w.-]+\\+)?json\\b/i.test(c.req.header('content-type') ?? '')) {
    return c.json({ ok: false, error: 'Expected an application/json body' }, 415)
  }
  const args = await c.req.json().catch(() => ({}))
  try {
    return c.json((await ${exportName}(args, c.env)) ?? null)
  } catch (e) {
    ${failure}
  }
})`;
}
