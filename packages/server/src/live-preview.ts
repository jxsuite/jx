/**
 * The project's working tree, browsable as a site, on an origin of its own.
 *
 * `site-preview.ts` serves the compiler's OUTPUT and argues at length for why that needs its own
 * origin. This is its sibling and the argument inverts: a live preview's paths mean the project's
 * SOURCES, which is what the editing server already serves — so the reason for a second origin here
 * is not that the paths would collide, it is everything else.
 *
 * **Lifetime.** One tab per project needs one origin per project, and the editing server is per
 * WINDOW: a tab pointed at it dies when that window closes, and two windows on one project would
 * produce two tabs. The map below is keyed by project root and lives for the process, exactly as
 * `site-preview.ts`'s does and for the same reason — no single window's teardown may close it.
 *
 * **Isolation.** A previewed page runs the project's own JavaScript, which routinely includes
 * third-party script. On the chromium build the studio shell is served BY the editing server, so a
 * preview mounted there would share `localStorage`, IndexedDB and service-worker scope with the
 * editor. A different port is a different origin, and on loopback that costs nothing.
 *
 * **Rules.** `serveProjectFile` serves the whole project root as an explicitly-temporary lane that
 * warns about itself. On the editor's origin that is Studio addressing files it already holds paths
 * for; on an origin running project script it is a way to read `.dev.vars`. This origin uses
 * `@jxsuite/site`'s allowlist instead, which defaults closed.
 *
 * What is served here that a published site would not have is confined to one namespace,
 * `/__jx_live__/`, dispatched ahead of everything: the runtime bundle, the reload client, the site
 * stylesheet, the reload stream, and the harness that runs one component or layout on its own
 * (`preview-harness.ts`). Not `/_jx/` — that is the extension-mount namespace, which a previewed
 * page still needs — and not `/__studio__/`, because a preview origin must not look like the
 * editor's.
 *
 * **The overlay is why this shows the canvas rather than the disk.** Studio publishes the bytes a
 * save WOULD write, per dirty document, and every read here prefers them. They are held in memory
 * and never written anywhere: there is no file to go stale, so a crash leaves a preview showing the
 * saved state, which is the right answer rather than a stale one.
 *
 * @docs framework/build/dev-server
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serveSite, siteContext, siteHeaders } from "@jxsuite/site/serve";
import { pageShell, problemShell } from "@jxsuite/site/shell";
import type { ShellOptions } from "@jxsuite/site/shell";
import { SERVABLE_ROOTS } from "@jxsuite/site/paths";
import { buildSiteStyleCSS } from "@jxsuite/site/site-style";
import type { AssetIO, SiteContext, SiteTree } from "@jxsuite/site/serve";
import type { EntryResolver } from "@jxsuite/site/bake-state";
import { ComposeError, readProjectConfig } from "@jxsuite/site/compose";
import type { DocumentParser, SiteIO } from "@jxsuite/site/compose";
import { buildProjectExtensionRegistry } from "@jxsuite/compiler/format-host";
import { isNonNullObject } from "@jxsuite/schema/guards";
import {
  projectClassSrc,
  projectMediaType,
  handleResolve,
  handleServerFunction,
  resolveEntryBody,
} from "./resolve.ts";
import type { ResolveBody } from "./resolve.ts";
import { createSseHub } from "./sse.ts";
import type { SseHub } from "./sse.ts";
import { LIVE_NAMESPACE, PREVIEW_CLIENT_JS } from "./preview-client.ts";
import { HARNESS_KEY_PARAM, composeHarness, harnessTarget } from "./preview-harness.ts";
import { HARNESS_ROUTE } from "@jxsuite/protocol/preview-harness";
import { problemMessage } from "@jxsuite/protocol/problem";
import type { FailureBody } from "@jxsuite/protocol/problem";
import type { JsonValue } from "@jxsuite/schema/types";
import { handleJxMounts } from "./jx-mounts.ts";
import { hostIsLoopbackOrAbsent, loopbackGate, originHostGate, secretsMatch } from "./net-guard.ts";
import { problem } from "./problem.ts";
import { scanFiles } from "./fs-glob.ts";
import { serve } from "#serve";
import { loadPreviewBundle } from "./preview-bundles.ts";

/** A running live preview for one project. */
export interface LivePreview {
  /** Origin to prefix a route with, e.g. `http://127.0.0.1:41234`. */
  origin: string;
  port: number;
  /** How many routes the tree currently answers — what a caller reports as `routes`. */
  routes: number;
  /** Problems the origin already knows about, named rather than thrown. */
  errors: string[];
}

/**
 * Coalescing window for a reload broadcast.
 *
 * Trailing, because a burst of keystrokes is one change as far as a reader is concerned. The max
 * wait is not belt-and-braces: a git checkout emits hundreds of events closer together than the
 * debounce, and a pure trailing timer would starve until the checkout finished.
 */
const RELOAD_DEBOUNCE_MS = 150;
const RELOAD_MAX_WAIT_MS = 1000;

/**
 * How long a retarget waits for a tab to say it heard.
 *
 * A closed tab's stream usually cancels promptly on loopback, but a frozen or back/forward-cached
 * one looks open and will not act. So the answer is acknowledged rather than assumed, and when the
 * wait loses the race the reader gets a second tab — the visible failure, chosen deliberately over
 * the invisible one.
 */
const ACK_TIMEOUT_MS = 250;

/**
 * How long an address the opener asked for may be exchanged for its keyed form.
 *
 * The caller opens a tab the moment it is told none took the route, but "opens" is the operating
 * system starting a browser, which on a cold machine is not quick.
 */
const HARNESS_GRANT_MS = 120_000;

/** Total bytes of unsaved documents one project may hold before the oldest are dropped. */
const OVERLAY_MAX_BYTES = 8 * 1024 * 1024;

/**
 * What Studio is looking at but has not written, per project.
 *
 * Deliberately NOT part of the running server. Studio may publish before anyone presses the button
 * — and the flush that runs on the way to opening a tab does exactly that — so an overlay tied to
 * an origin's lifetime would drop the newest edit precisely on the first render, which is the one
 * the author is watching for.
 */
interface Overlay {
  files: Map<string, string>;
  /** Paths the budget had to drop, so a caller can say so rather than showing stale content. */
  dropped: string[];
}

const overlays = new Map<string, Overlay>();

/** This project's overlay, created on demand. */
function overlayFor(projectRoot: string): Overlay {
  let overlay = overlays.get(projectRoot);
  if (!overlay) {
    overlay = { dropped: [], files: new Map() };
    overlays.set(projectRoot, overlay);
  }
  return overlay;
}

interface Running extends LivePreview {
  server: { stop: (closeActiveConnections?: boolean) => Promise<void> };
  hub: SseHub;
  /** This origin's own resolver credential, distinct from any editing server's. */
  token: string;
  /**
   * What a harness address must carry before its test values are applied (`preview-harness.ts`).
   *
   * Minted with the origin and never logged or written into a page: the only place it appears is
   * the address this origin sends its own opener's tab to.
   */
  harnessKey: string;
  /**
   * The one harness address the opener has asked for and no tab has fetched yet.
   *
   * The opener is told an origin and joins the route to it itself, so the first request for an
   * address it asked for arrives without the key. This is how that request is told from one anybody
   * else wrote: it is for exactly the address the opener named, once, and soon.
   */
  harnessGrant: { address: string; expires: number } | null;
  /** Bumped per retarget, so a late ack cannot answer for the current one. */
  generation: number;
  pendingAck: { gen: number; settle: (acked: boolean) => void } | null;
  reloadTimer: ReturnType<typeof setTimeout> | null;
  /** When the current burst started, so the max wait can fire through a storm of events. */
  burstStartedAt: number | null;
  /** Recomputed when the tree moves under it. */
  cache: { paths: string[]; context: SiteContext } | null;
}

/** One origin per project root — a second Open in Browser reuses the first one's port. */
const running = new Map<string, Running>();
/** Origins mid-bind, so two starts racing for one project share a server. */
const starting = new Map<string, Promise<Running>>();

/** The runtime bundle is the same bytes for every project, so it is read once per process. */
let runtimeBundle: string | null = null;

/**
 * The `@jxsuite/runtime` browser bundle (`preview-bundles.ts` says where it comes from). Every page
 * imports it, so a failure here is a blank page.
 */
async function loadRuntimeBundle(): Promise<string> {
  runtimeBundle ??= await loadPreviewBundle("runtime");
  return runtimeBundle;
}

/** The body eraser's browser bundle, built once per process, the first time a page asks for it. */
let eraserBundle: string | null = null;

/**
 * `@jxsuite/erase/browser` as one browser module (`spec.md` §23.1). A page fetches it only when a
 * function body is TypeScript, so most previews never ask, and none pays for it at startup. A build
 * that fails is not kept, so the next page that needs it tries again.
 */
async function loadEraserBundle(): Promise<string> {
  eraserBundle ??= await loadPreviewBundle("eraser");
  return eraserBundle;
}

/** Every path under a servable root, plus anything the overlay is holding. */
async function treePaths(projectRoot: string, overlay: Map<string, string>): Promise<string[]> {
  const found = new Set<string>(overlay.keys());
  for (const root of SERVABLE_ROOTS) {
    const dir = resolve(projectRoot, root);
    if (!existsSync(dir)) {
      continue;
    }
    for await (const match of scanFiles("**/*", dir)) {
      found.add(`${root}${match.replaceAll("\\", "/")}`);
    }
  }
  return [...found];
}

/**
 * Parse a non-JSON page through the project's own format registry.
 *
 * This is the capability a Worker does not have and a desktop backend does, and it is the whole
 * difference between a markdown page rendering and reporting that its parser does not run here.
 */
function documentParser(projectRoot: string): DocumentParser {
  return async (path, text) => {
    try {
      /* `project.json` is the file that NAMES the extensions, so the registry is empty without it —
         which is not "no parser for .md" but "no extensions at all", and the page reported that it
         needed a parser this host does not run while the host was in fact running one. Read through
         the overlay like every other read here, so adding `@jxsuite/parser` to the project renders
         markdown without saving first. */
      const config = await readProjectConfig({
        paths: () => [],
        read: (file) => readTreeFile(projectRoot, file),
      });
      const { formats } = await buildProjectExtensionRegistry(projectRoot, config);
      const entry = formats.byExtension(extname(path), "parse");
      if (!entry) {
        return null;
      }
      // A page format answers a JxDocument; one that throws instead is caught below.
      return await entry.parseDocument(text, { path });
    } catch {
      /* A format that throws is a broken project, not a broken preview: returning null lets the
         composer report the page by name rather than taking the whole origin down. */
      return null;
    }
  };
}

/** One file's text, overlay first — which is what makes this the canvas rather than the disk. */
async function readTreeFile(projectRoot: string, path: string): Promise<string | null> {
  const overlaid = overlayFor(projectRoot).files.get(path);
  if (overlaid !== undefined) {
    return overlaid;
  }
  try {
    return await readFile(join(projectRoot, path), "utf8");
  } catch {
    return null;
  }
}

/** Reading the tree, overlay first — which is what makes this the canvas rather than the disk. */
function makeIO(projectRoot: string, paths: string[]): SiteTree {
  const io: SiteIO = {
    parse: documentParser(projectRoot),
    paths: () => paths,
    read: (path) => readTreeFile(projectRoot, path),
  };
  const assets: AssetIO = {
    bytes: async (path) => {
      const overlaid = overlayFor(projectRoot).files.get(path);
      if (overlaid !== undefined) {
        return new TextEncoder().encode(overlaid);
      }
      try {
        return new Uint8Array(await readFile(join(projectRoot, path)));
      } catch {
        return null;
      }
    },
  };
  return { assets, io };
}

/** The route table and project config, recomputed only when something moved under them. */
async function ensureCache(entry: Running, projectRoot: string) {
  if (entry.cache) {
    return entry.cache;
  }
  const paths = await treePaths(projectRoot, overlayFor(projectRoot).files);
  const { io } = makeIO(projectRoot, paths);
  const context = await siteContext(io);
  entry.cache = { context, paths };
  entry.routes = context.routes.length;
  return entry.cache;
}

/** Drop the derived view of the tree; the next request rebuilds it. */
function invalidate(entry: Running) {
  entry.cache = null;
}

/** `project.json`'s `style` as a stylesheet, or empty when the project declares none. */
function siteStyleCss(context: SiteContext): string {
  const { style } = context.config;
  // Project.json is hand-edited JSON, so a declared `style` may still be a non-object
  if (!style || !isNonNullObject(style)) {
    return "";
  }
  const media = context.config.$media ?? {};
  /* Identity transposition: a browser tab IS the viewport, so `100vh` already means what it says.
     The canvas passes a real transposer because its viewport is an iframe it sizes to content. */
  return buildSiteStyleCSS(style, media, (value) => value);
}

/** How this origin shells a page, whichever lane composed it. */
function shellOptions(entry: Running): ShellOptions {
  return {
    base: "/",
    clientScriptUrl: `${LIVE_NAMESPACE}/client.js`,
    eraserUrl: `${LIVE_NAMESPACE}/eraser.js`,
    resolveToken: entry.token,
    runtimeUrl: `${LIVE_NAMESPACE}/runtime.js`,
    styleUrl: `${LIVE_NAMESPACE}/site.css`,
  };
}

/** A page that says what stopped a harness from rendering, at the status that names whose it is. */
function harnessProblem(message: string, status: number): Response {
  return new Response(problemShell(message), {
    headers: siteHeaders("text/html; charset=utf-8"),
    status,
  });
}

/** A fresh harness key: 256 random bits, spelled so it needs no encoding in a query. */
function mintHarnessKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * A harness address that carries test values, as asked for and as this origin will answer it.
 *
 * Null for anything else: a route, a harness address with no values (which needs no key), an
 * address on another origin, and text that is no address.
 */
function harnessAddresses(entry: Running, route: string): { asked: string; keyed: string } | null {
  let url: URL;
  try {
    url = new URL(route, entry.origin);
  } catch {
    return null;
  }
  if (
    url.origin !== entry.origin ||
    !url.pathname.startsWith(HARNESS_ROUTE) ||
    !url.searchParams.has("props")
  ) {
    return null;
  }
  const asked = `${url.pathname}${url.search}`;
  return { asked, keyed: `${asked}&${HARNESS_KEY_PARAM}=${entry.harnessKey}` };
}

/**
 * Whether this request is the opener's own first fetch of an address it asked for.
 *
 * Spent by the asking, in time or past it, so it answers one request.
 */
function takeHarnessGrant(entry: Running, address: string): boolean {
  const grant = entry.harnessGrant;
  if (!grant || grant.address !== address) {
    return false;
  }
  entry.harnessGrant = null;
  return Date.now() <= grant.expires;
}

/**
 * Run one component or layout on its own (`preview-harness.ts`).
 *
 * Composed and shelled exactly as a route is, so the reload client is on the page and an edit to
 * the component reloads it. What differs is only where the document came from.
 *
 * Test values are applied only to an address carrying this origin's key. One that carries values
 * and no key is either the opener's first fetch, which is sent on to the keyed address, or somebody
 * else's writing, which renders the component with its defaults.
 *
 * @param entry - The running origin.
 * @param projectRoot - The project it serves.
 * @param url - The request's address. Its path is read as SENT, not decoded: the harness normalizes
 *   it the way every other read on this origin does, and decoding twice would turn `%252e` into a
 *   dot.
 */
async function serveHarness(entry: Running, projectRoot: string, url: URL): Promise<Response> {
  const surfacePath = url.pathname.slice(HARNESS_ROUTE.length);
  const { search } = url;
  const presented = url.searchParams.get(HARNESS_KEY_PARAM);
  const keyed = presented !== null && secretsMatch(presented, entry.harnessKey);
  if (presented === null && takeHarnessGrant(entry, `${url.pathname}${search}`)) {
    return new Response(null, {
      headers: {
        ...siteHeaders("text/plain; charset=utf-8"),
        Location: `${url.pathname}${search}&${HARNESS_KEY_PARAM}=${entry.harnessKey}`,
      },
      status: 302,
    });
  }
  const { context, paths } = await ensureCache(entry, projectRoot);
  const target = harnessTarget(surfacePath, paths);
  if (!target) {
    /* Not the path back: an address is anyone's to write, and this one named nothing here. */
    return harnessProblem("This address names no component or layout in this project.", 404);
  }
  const { io } = makeIO(projectRoot, paths);
  try {
    const page = await composeHarness(io, context.config, target, search, keyed);
    return new Response(pageShell(page, shellOptions(entry)), {
      headers: siteHeaders("text/html; charset=utf-8"),
    });
  } catch (error) {
    if (error instanceof ComposeError) {
      return harnessProblem(error.message, 500);
    }
    throw error;
  }
}

/** Serve one request on a preview origin. */
async function handle(entry: Running, projectRoot: string, req: Request): Promise<Response> {
  const url = new URL(req.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return problem("invalidRequest", "Bad request");
  }

  /*
   * The host's own namespace, ahead of everything. A project that happens to hold
   * `pages/__jx_live__/x.json` loses that one route, which is the documented cost of having a
   * namespace at all — and it is not in SERVABLE_ROOTS, so no project file is addressable here.
   */
  if (pathname.startsWith(`${LIVE_NAMESPACE}/`)) {
    const surface = pathname.slice(LIVE_NAMESPACE.length + 1);

    /* The two places the harness key travels: a retarget's event on the stream, and the redirect
       and address of the harness itself. A page on a name its owner points at this machine is
       same-origin with what answers here, so it would read both, and with the key it could send
       the author's browser to this origin's real address carrying values of its own. Its `Host`
       is that name, and no reader of this origin has one that is not loopback. */
    if (
      (surface === "reload" || pathname.startsWith(HARNESS_ROUTE)) &&
      !hostIsLoopbackOrAbsent(req)
    ) {
      return problem("forbidden", "Forbidden");
    }

    if (surface === "reload") {
      return entry.hub.handleSSE(req);
    }

    /* What a client asks when EventSource has failed enough times that "restarting" and "gone" need
       telling apart. A live origin always answers; a dead one refuses the connection. */
    if (surface === "ping") {
      return new Response("ok", { headers: siteHeaders("text/plain; charset=utf-8") });
    }

    if (surface === "ack" && req.method === "POST") {
      let body: { gen?: number };
      try {
        /* SAFETY: PREVIEW_CLIENT_JS is this route's only client and posts `{ gen }` with the
           generation it applied; `gen` is only compared with `===`, so a stray value merely fails
           to settle the pending acknowledgement. */
        body = (await req.json()) as { gen?: number };
      } catch {
        return problem("invalidRequest", "Invalid JSON body");
      }
      if (entry.pendingAck && body.gen === entry.pendingAck.gen) {
        entry.pendingAck.settle(true);
      }
      return new Response(null, { status: 204 });
    }

    if (surface === "runtime.js") {
      return new Response(await loadRuntimeBundle(), {
        headers: {
          /* Immutable: the bundle is this build's, and a preview reload must not re-fetch 120 KB
             of runtime every time a keystroke lands. */
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Type": "text/javascript; charset=utf-8",
        },
      });
    }

    if (surface === "eraser.js") {
      return new Response(await loadEraserBundle(), {
        headers: {
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Type": "text/javascript; charset=utf-8",
        },
      });
    }

    if (surface === "client.js") {
      return new Response(PREVIEW_CLIENT_JS, {
        headers: {
          "Cache-Control": "no-cache",
          "Content-Type": "text/javascript; charset=utf-8",
        },
      });
    }

    if (surface === "site.css") {
      const { context } = await ensureCache(entry, projectRoot);
      return new Response(siteStyleCss(context), {
        headers: siteHeaders("text/css; charset=utf-8"),
      });
    }

    if (pathname.startsWith(HARNESS_ROUTE) && req.method === "GET") {
      return serveHarness(entry, projectRoot, url);
    }

    return problem("notFound", "Not found");
  }

  /*
   * The resolver, on this origin's OWN credential.
   *
   * Both routes do a dynamic `import()` of project code, so they are gated exactly as the editing
   * server gates them — token, Origin, Host, Fetch Metadata — but against a token minted for this
   * origin, so compromising one does not hand over the other. The page's own POST is same-origin,
   * which the strict policy admits.
   *
   * Without them a content collection renders as an empty list: `ContentEntry` always needs a
   * server. That is the difference between previewing a site and previewing its chrome.
   */
  if ((pathname === "/__jx_resolve__" || pathname === "/__jx_server__") && req.method === "POST") {
    const gate = loopbackGate(req, url, entry.token);
    if (gate) {
      return gate;
    }
    return pathname === "/__jx_resolve__"
      ? handleResolve(req, projectRoot, projectRoot)
      : handleServerFunction(req, projectRoot);
  }

  /* Extension server mounts — a previewed page's content and data endpoints. Origin-gated rather
     than token-gated for the reason the editing server gives: a page cannot rewrite the URLs its
     own content asks for, so a token is the wrong instrument. */
  if (pathname.startsWith("/_jx/")) {
    const gate = originHostGate(req, "embeddable");
    if (gate) {
      return gate;
    }
    const mounted = await handleJxMounts(req, url, projectRoot);
    if (mounted) {
      return mounted;
    }
  }

  const { context, paths } = await ensureCache(entry, projectRoot);
  const { assets, io } = makeIO(projectRoot, paths);
  return serveSite(pathname, io, assets, context, {
    mediaType: (path) => projectMediaType(projectRoot, path),
    resolveEntry: entryResolver(projectRoot),
    shell: shellOptions(entry),
  });
}

/**
 * The state-entry keys the resolver must not hand a class as config, beyond the `$`-keys
 * {@link resolveEntryBody} takes off itself: the rest of spec.md §12.3's reserved set.
 */
const ENTRY_RESERVED: ReadonlySet<string> = new Set(["timing", "default", "description"]);

/**
 * A page's build-time class entries, resolved here before the page is shelled
 * (`@jxsuite/site/bake-state`), the way a build resolves them.
 *
 * The runtime could resolve each one through `/__jx_resolve__`, and did, but it posts an entry with
 * no page around it: its class saw an empty route, so a `ContentEntry` whose `id` is
 * `#/$params/slug` read no slug, resolved to `null`, and a dynamic route like `pages/posts/[slug]`
 * rendered with no entry and none of its images. Resolved here, each entry sees the route the page
 * was composed for and every entry resolved before it, which is what a build hands it as
 * `_document`.
 *
 * An entry whose class this host cannot name (no `$src`, and no enabled extension provides its
 * `$prototype`) is left for the runtime, as before.
 */
function entryResolver(projectRoot: string): EntryResolver {
  return async (def, page) => {
    const $src = def.$src ?? (await projectClassSrc(projectRoot, def.$prototype));
    if ($src === undefined) {
      return null;
    }
    const body: ResolveBody = {
      // A relative `$src` resolves against the declaring page's directory, as in a build.
      $base: pathToFileURL(join(projectRoot, page.route.sourcePath)).href,
      $src,
    };
    for (const [key, value] of Object.entries(def)) {
      if (key !== "$src" && key !== "$base" && !ENTRY_RESERVED.has(key)) {
        /* SAFETY: a composed page's state was parsed out of the project's documents, so each
           member of one of its entries is JSON. */
        body[key] = value as ResolveBody[string];
      }
    }
    const answer = await resolveEntryBody(body, projectRoot, projectRoot, page);
    if (!answer.ok) {
      throw new Error(await answerMessage(answer));
    }
    /* SAFETY: a resolved answer is the class's value, which `resolveEntryBody` serializes with
       `Response.json`. */
    return { value: (await answer.json()) as JsonValue };
  };
}

/** What a refused resolve says about itself: a problem's `detail`, or its plain-text body. */
async function answerMessage(answer: Response): Promise<string> {
  const text = await answer.text();
  let body: FailureBody = text;
  try {
    /* SAFETY: the text parsed as JSON. */
    body = JSON.parse(text) as JsonValue;
  } catch {
    // Not JSON: a plain-text refusal is its own message.
  }
  return problemMessage(body, answer.status);
}

/**
 * Start (or reuse) the live preview origin for `projectRoot`.
 *
 * Always answers: unlike `startSitePreview`, there is nothing to have built first. A project with
 * no pages yet gets an origin that 404s honestly rather than no origin at all.
 */
export async function startLivePreview(projectRoot: string): Promise<LivePreview> {
  const existing = running.get(projectRoot);
  if (existing) {
    await ensureCache(existing, projectRoot);
    return report(existing, projectRoot);
  }
  let pending = starting.get(projectRoot);
  if (!pending) {
    pending = listen(projectRoot).finally(() => starting.delete(projectRoot));
    starting.set(projectRoot, pending);
  }
  const entry = await pending;
  /* Counted before answering, because the caller reports it to the author and "0 pages" from a site
     with pages is worse than the moment it costs to walk the tree. */
  await ensureCache(entry, projectRoot);
  return report(entry, projectRoot);
}

/** Bind the live preview origin for `projectRoot` and register it. */
async function listen(projectRoot: string): Promise<Running> {
  const entry: Running = {
    burstStartedAt: null,
    cache: null,
    errors: [],
    generation: 0,
    harnessGrant: null,
    harnessKey: mintHarnessKey(),
    hub: createSseHub(),
    origin: "",
    pendingAck: null,
    port: 0,
    reloadTimer: null,
    routes: 0,
    server: { stop: async () => {} },
    token: crypto.randomUUID(),
  };

  const server = await serve({
    fetch: (req) => handle(entry, projectRoot, req),
    hostname: "127.0.0.1",
    /* The composed page is assembled per request and the stream is long-lived; the dev server's
       generous idle timeout applies here for the same reason. */
    idleTimeout: 120,
    port: 0,
  });
  entry.server = server;
  // `server.url` rather than `server.port`: the origin is the thing being handed to a browser, and
  // Reading it from the server that is actually listening cannot disagree with it.
  entry.origin = server.url.origin;
  entry.port = Number(server.url.port);
  running.set(projectRoot, entry);
  return entry;
}

/** What a caller hands back to Studio. */
function report(entry: Running, projectRoot: string): LivePreview {
  return {
    errors: overlayErrors(projectRoot),
    origin: entry.origin,
    port: entry.port,
    routes: entry.routes,
  };
}

/** The origin already serving `projectRoot`, without starting one. */
export function livePreviewOrigin(projectRoot: string): string | null {
  return running.get(projectRoot)?.origin ?? null;
}

/** How many tabs are holding this project's reload stream. */
export function livePreviewClients(projectRoot: string): number {
  return running.get(projectRoot)?.hub.clientCount() ?? 0;
}

/**
 * Publish the bytes a save WOULD write for one document.
 *
 * Byte-identical to a save by construction — Studio serializes through the same function
 * `writeFile` uses — so what the reader sees and what saving would produce cannot drift.
 */
export function setLivePreviewOverlay(projectRoot: string, path: string, contents: string): void {
  const overlay = overlayFor(projectRoot);
  if (overlay.files.get(path) === contents) {
    /* Identical bytes are not a change. Studio hashes before publishing too, but a backend that
       reloads a tab because a keystroke was undone would be wrong on its own account. */
    return;
  }
  overlay.files.set(path, contents);
  enforceOverlayBudget(overlay);
  touched(projectRoot);
}

/** Drop one document's overlay, or every one of them. */
export function clearLivePreviewOverlay(projectRoot: string, path?: string): void {
  const overlay = overlays.get(projectRoot);
  if (!overlay) {
    return;
  }
  if (path === undefined) {
    if (overlay.files.size === 0 && overlay.dropped.length === 0) {
      return;
    }
    overlay.files.clear();
    overlay.dropped = [];
  } else if (!overlay.files.delete(path)) {
    return;
  }
  touched(projectRoot);
}

/**
 * Keep the overlay bounded, and SAY what was given up.
 *
 * An overlay that silently forgets a document is worse than one that admits it: the reader would be
 * shown the saved bytes for a file the author is actively editing, with nothing anywhere to explain
 * the difference. Insertion order is edit order, so the oldest entry is the least recently
 * written.
 */
function enforceOverlayBudget(overlay: Overlay): void {
  let total = 0;
  for (const value of overlay.files.values()) {
    total += value.length;
  }
  while (total > OVERLAY_MAX_BYTES && overlay.files.size > 1) {
    // SAFETY: the loop runs only while `files.size > 1`, so the key iterator has a first entry.
    const oldest = overlay.files.keys().next().value as string;
    total -= overlay.files.get(oldest)?.length ?? 0;
    overlay.files.delete(oldest);
    if (!overlay.dropped.includes(oldest)) {
      overlay.dropped.push(oldest);
    }
  }
}

/** What a caller reports beside the routes: the unsaved documents this origin gave up on. */
function overlayErrors(projectRoot: string): string[] {
  return (overlays.get(projectRoot)?.dropped ?? []).map(
    (path) => `${path} is too large to preview unsaved; it is shown as last saved.`,
  );
}

/** The tree changed, from whichever side. Invalidate the derived view and coalesce a reload. */
function touched(projectRoot: string): void {
  const entry = running.get(projectRoot);
  if (!entry) {
    return;
  }
  invalidate(entry);
  scheduleReload(entry);
}

/** Something moved on disk — a save, a git checkout, another editor. */
export function notifyLivePreviewChange(projectRoot: string): void {
  touched(projectRoot);
}

/**
 * Coalesce a burst into one reload.
 *
 * A save fires twice — the overlay clears and the watcher reports the write — and both compose to
 * identical bytes, so folding them here is what makes one save one reload.
 */
function scheduleReload(entry: Running): void {
  const now = Date.now();
  entry.burstStartedAt ??= now;
  if (entry.reloadTimer) {
    clearTimeout(entry.reloadTimer);
  }
  const sinceBurstStart = now - entry.burstStartedAt;
  const delay = Math.max(0, Math.min(RELOAD_DEBOUNCE_MS, RELOAD_MAX_WAIT_MS - sinceBurstStart));
  entry.reloadTimer = setTimeout(() => {
    entry.reloadTimer = null;
    entry.burstStartedAt = null;
    entry.hub.broadcast();
  }, delay);
}

/**
 * Point the project's open tab at `route`, and report whether one actually took it.
 *
 * `false` means the caller should open a tab itself: either nothing is connected, or what is
 * connected did not answer inside {@link ACK_TIMEOUT_MS}. The acknowledgement is what keeps a
 * frozen or back/forward-cached tab — which looks connected and will not act — from swallowing the
 * request silently.
 *
 * This is also where a harness address gets its key, because the caller is this origin's opener and
 * nobody else can reach here. A tab that takes the route is sent the keyed address. When none does,
 * the caller opens the address it asked for, without a key it never saw, so that one address is
 * granted one exchange for the keyed form ({@link takeHarnessGrant}).
 */
export async function navigateLivePreview(projectRoot: string, route: string): Promise<boolean> {
  const entry = running.get(projectRoot);
  if (!entry) {
    return false;
  }
  const harness = harnessAddresses(entry, route);
  const grant = () => {
    entry.harnessGrant = harness && {
      address: harness.asked,
      expires: Date.now() + HARNESS_GRANT_MS,
    };
    return false;
  };
  if (entry.hub.clientCount() === 0) {
    return grant();
  }
  entry.generation += 1;
  const gen = entry.generation;
  const acked = new Promise<boolean>((settle) => {
    entry.pendingAck = { gen, settle };
    setTimeout(() => {
      if (entry.pendingAck?.gen === gen) {
        entry.pendingAck = null;
        settle(false);
      }
    }, ACK_TIMEOUT_MS);
  });
  entry.hub.broadcastEvent("navigate", { gen, route: harness?.keyed ?? route });
  const result = await acked;
  if (entry.pendingAck?.gen === gen) {
    entry.pendingAck = null;
  }
  return result || grant();
}

/** Stop every preview origin (process teardown, and what the tests close their ports with). */
export function stopLivePreviews(): void {
  for (const entry of running.values()) {
    if (entry.reloadTimer) {
      clearTimeout(entry.reloadTimer);
    }
    void entry.server.stop(true);
  }
  running.clear();
}
