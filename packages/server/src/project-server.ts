/**
 * The desktop hub's per-window project server (`createProjectServer`).
 *
 * It serves three surfaces from a single loopback-bound server (`serve.ts`, which is `node:http` in
 * the packaged app and `Bun.serve` under Bun):
 *
 * - The studio shell + canvas iframe doc + iframe bundle, under a non-colliding studio namespace
 *   (so a project's own asset tree never collides);
 * - Project files at their natural URLs (absolute-under-root, root-relative, and public/), each
 *   contained against path traversal and symlink escape;
 * - The canonical resolve routes (the jx-resolve and jx-server POST endpoints) plus the WS-RPC
 *   dispatch, both gated by a per-server token.
 *
 * SECURITY MODEL (see the spec's SECURITY block):
 *
 * - Loopback bind (127.0.0.1) is the PRIMARY control: other local processes / LAN pages cannot read
 *   a loopback page's location, so they cannot steal the URL token.
 * - The token is the HARD gate on every privileged surface — the WS upgrade and the two HTTP
 *   resolve routes (which both do dynamic import() and are therefore RCE-capable).
 * - Origin/Host is BEST-EFFORT defense-in-depth: a loopback Origin host {127.0.0.1, localhost, ::1}
 *   or an absent Origin is accepted; the privileged HTTP routes additionally reject a Host header
 *   that is not loopback (anti-DNS-rebinding).
 * - File reads and the project write-path are contained with a lexical relative() check plus a
 *   realpath re-check (symlink containment).
 */

import { resolve, sep } from "node:path";
import { serve } from "#serve";
import type { ServeServer, ServeSocket } from "./serve.ts";
import { handleJxMounts } from "./jx-mounts.ts";
import {
  handleResolve,
  handleServerFunction,
  projectAssetMounts,
  withProjectMediaType,
} from "./resolve.ts";
import { handleAiApi } from "./ai-api.ts";
import { handleImportApi } from "./import-api.ts";
import { resolveProjectNpmPath } from "./npm-path.ts";
import type { ImportApiOptions } from "./import-api.ts";
import {
  decodeAndNormalizePath,
  loopbackGate,
  originHostGate,
  serveContained,
  serveProjectFile,
} from "./net-guard.ts";
import { serveStoreFile } from "./storage-api.ts";
import { problem } from "./problem.ts";
import { createLoopbackAuthorizer, OAUTH_CALLBACK_PATH } from "./oauth-loopback.ts";
import type { LoopbackAuthorizer } from "./oauth-loopback.ts";
import type { FsEventBatch } from "./sse.ts";
import type { JsonPrimitive, JsonValue } from "@jxsuite/schema/types";
import type { ProblemDetails } from "@jxsuite/protocol";
import { bundleToString } from "@jxsuite/compiler/bundler";

/**
 * What a handler answers, sent as the reply frame's `result`: anything `JSON.stringify` encodes,
 * with `undefined` sent as `null`. Objects are admitted by kind rather than by JSON shape because
 * handlers answer with typed values, and TypeScript never treats an interface as a `JsonValue`.
 */
export type RpcResult = JsonPrimitive | object | undefined;

/**
 * The socket a request arrived on, for a handler that keeps talking to it after its reply: the
 * project state subscription (`project-state.md` §3.2), whose later events go to the subscribing
 * socket alone and end when it closes.
 */
export interface RpcConnection {
  /** The socket's number, the same for every request it carries and unique within the server. */
  readonly id: number;
  /** Send one text frame to this socket; `false` when it has closed. */
  send: (frame: string) => boolean;
  /**
   * How many bytes this socket still holds for a peer that has not read them, `0` once it has
   * closed: a handler that streams checks it before it sends more.
   */
  buffered: () => number;
  /** Run `listener` once this socket closes (at once when it already has). */
  onClose: (listener: () => void) => void;
  /**
   * Run `listener` right after this request's reply is sent, before any other frame can be, so a
   * frame the handler holds back cannot overtake the reply it follows.
   */
  afterReply: (listener: () => void) => void;
}

/**
 * A refusal carried as an RFC 9457 problem document: the reply frame carries it as `problem` beside
 * the `error` sentence, so a client can read its members (a `412` precondition failure names what
 * is on disk, `project-state.md` §5).
 */
export class RpcProblemError extends Error {
  readonly problem: ProblemDetails;

  constructor(details: ProblemDetails) {
    super(details.detail ?? details.title);
    this.name = "RpcProblemError";
    this.problem = details;
  }
}

/**
 * One RPC method: the request frame's decoded `params` in, the reply's `result` out. The connection
 * is given to every request the server dispatches; a handler that never needs it leaves it off.
 */
export type RpcHandler = (
  params: JsonValue | undefined,
  connection?: RpcConnection,
) => Promise<RpcResult>;

/**
 * What an unsolicited push carries as its `params`: JSON, or the filesystem batch the sidebar
 * consumes (the same batch the dev server sends as its SSE `fs` event).
 */
export type RpcPushParams = JsonValue | FsEventBatch;

/** An RPC request frame as the shell sends it: the id the reply echoes, and what to dispatch. */
export interface RpcRequestFrame {
  id: number;
  method: string;
  params?: JsonValue;
}

/** A resolved per-window session: its project root plus its RPC handler map. */
export interface ProjectServerSession {
  projectRoot: string | null;
  handlers: Record<string, RpcHandler>;
}

export interface CreateProjectServerOptions {
  /**
   * Resolve the session for a given window id (the `win` query param / stashed socket data). the
   * single-window launcher passes `() => defaultSession`; the Electron hub swaps it for a
   * per-window lookup. A missing/unknown window returns `null`, which the routes treat as a 404
   * fail-closed.
   */
  resolveSession: (winId: string | null) => ProjectServerSession | null;
  /** Absolute dir holding the studio shell + canvas.html + dist/. */
  studioDir: string;
  /** Per-server RPC token. Defaults to a fresh random UUID. */
  rpcToken?: string;
  /** Bind hostname. Defaults to loopback 127.0.0.1. */
  hostname?: string;
  /** Bind port. Defaults to 0 (ephemeral). */
  port?: number;
  /**
   * Enable the AI-guided site-import endpoint (POST `/__studio__/import-site`). Absent disables the
   * route. It writes to the filesystem, so it is gated with the rpcToken like `/__jx_resolve__`.
   */
  importApi?: ImportApiOptions;
}

export interface ProjectServerHandle {
  server: ServeServer<{ winId: string | null }>;
  url: string;
  wsUrl: string;
  rpcToken: string;
  canvasUrl: string;
  /**
   * Push an UNSOLICITED message to the connected shells — the server-to-client half of the RPC.
   *
   * Every other frame on this socket answers an `id` the client chose; these carry a `method` and
   * no `id`, which is how the client's dispatcher tells the two apart. It exists because some
   * things the shell must know are not answers to anything it asked: a file changed on disk, or
   * another window wants this one raised.
   *
   * @param winId - Deliver only to sockets stashed with this window id; omit for every socket.
   * @returns How many sockets the message reached — 0 means nothing is listening yet.
   */
  push: (method: string, params?: RpcPushParams, winId?: string | null) => number;
  /**
   * The RFC 8252 loopback authorization host. The desktop launcher drives it: `begin()` for the URL
   * to open in the user's browser, then `await pending.code` and {@link exchangeCode}.
   */
  authorizer: LoopbackAuthorizer;
  stop: () => void;
}

/**
 * Create and start a shared project server bound to loopback.
 *
 * @param options - See {@link CreateProjectServerOptions}.
 * @returns A handle with the bound url/wsUrl, the rpcToken, the canvas iframe URL, and stop().
 */
export async function createProjectServer(
  options: CreateProjectServerOptions,
): Promise<ProjectServerHandle> {
  const {
    resolveSession,
    studioDir,
    rpcToken = crypto.randomUUID(),
    hostname = "127.0.0.1",
    port = 0,
  } = options;

  // Bundle cache for npm bare specifiers (mirrors server.ts).
  const bundleCache = new Map<string, string>();

  /* Outstanding OAuth authorizations (RFC 8252). Per server, so a stopped server abandons them. */
  const authorizer: LoopbackAuthorizer = createLoopbackAuthorizer();

  /* Live shell sockets, so the server can speak first (see ProjectServerHandle.push). Membership is
     the socket's whole lifetime — added on open, dropped on close — so a push after a window is
     gone reaches nobody rather than throwing. */
  const sockets = new Set<ServeSocket<{ winId: string | null }>>();
  /** What each socket runs when it closes (see RpcConnection.onClose). */
  const closeListeners = new WeakMap<ServeSocket<{ winId: string | null }>, (() => void)[]>();
  /** Each socket's number (see RpcConnection.id). */
  const socketIds = new WeakMap<ServeSocket<{ winId: string | null }>, number>();
  let socketSerial = 0;

  /** The connection a handler is handed for a request on `ws`; `replied` collects afterReply. */
  const connectionFor = (
    ws: ServeSocket<{ winId: string | null }>,
    replied: (() => void)[],
  ): RpcConnection => ({
    id: socketIds.get(ws) ?? 0,
    afterReply: (listener) => {
      replied.push(listener);
    },
    buffered: () => (sockets.has(ws) ? ws.getBufferedAmount() : 0),
    onClose: (listener) => {
      const listeners = closeListeners.get(ws);
      if (listeners === undefined) {
        listener();
      } else {
        listeners.push(listener);
      }
    },
    send: (frame) => {
      if (!sockets.has(ws)) {
        return false;
      }
      ws.send(frame);
      return true;
    },
  });

  const server = await serve<{ winId: string | null }>({
    hostname,
    port,
    // Keep SSE/AI streams alive (mirrors the dev server's generous idle timeout).
    idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url);
      // Decode the pathname ONCE, then run ALL containment on the decoded path. Reject a path that
      // Still contains an encoded dot/slash after one decode (over-encoding bypass attempt).
      const decoded = decodeAndNormalizePath(url);
      if ("reject" in decoded) {
        return decoded.reject;
      }
      const { normPath } = decoded;

      const winId = url.searchParams.get("win");

      /*
       * 0. The OAuth loopback redirect (RFC 8252 §7.3).
       *
       *    **Exempt from the token, and only from the token.** The provider redirects the user's
       *    own browser here; that navigation carries whatever the provider's `redirect_uri` said,
       *    and a page cannot append a secret to a URL it does not compose. Gating it on the token
       *    would make the flow impossible rather than safe.
       *
       *    What replaces the token is the `state` parameter, which is unguessable, single-use and
       *    compared in constant time — plus the Host and Fetch Metadata checks, which still apply.
       *    An IdP redirect is exactly the one cross-site shape the strict policy admits: a
       *    top-level GET document navigation, a person following a link.
       */
      if (normPath === OAUTH_CALLBACK_PATH) {
        const gate = originHostGate(req, "strict");
        if (gate) {
          return gate;
        }
        const callback = authorizer.handleCallback(url);
        if (callback) {
          return callback;
        }
      }

      // 1. WebSocket upgrade — token + loopback Origin/Host are the hard gate.
      const upgrade = req.headers.get("upgrade");
      if (upgrade && upgrade.toLowerCase() === "websocket") {
        const gate = loopbackGate(req, url, rpcToken);
        if (gate) {
          return gate;
        }
        if (srv.upgrade(req, { data: { winId } })) {
          return;
        }
        return problem("invalidRequest", "Upgrade failed");
      }

      /*
       * 2. AI proxy. Gated with the token, like every other surface that spends something: this
       *    route forwards to a provider on the user's key, so an ungated one is an open relay for
       *    any local process — and it was dispatched ahead of every gate. The token is what the
       *    desktop shell appends to this URL; a request without one is refused.
       */
      if (normPath.startsWith("/__studio__/ai/")) {
        const gate = loopbackGate(req, url, rpcToken);
        if (gate) {
          return gate;
        }
        const aiUrl = new URL(req.url);
        aiUrl.pathname = normPath.replace("/__studio__/ai/", "/__studio/ai/");
        const aiResponse = await handleAiApi(req, aiUrl);
        if (aiResponse) {
          return aiResponse;
        }
      }

      // 2b. AI-guided site import — writes to the filesystem and drives a browser, so token +
      //     Loopback Origin/Host are the hard gate (same as the RCE-capable routes below).
      if (normPath === "/__studio__/import-site" && req.method === "POST") {
        const { importApi } = options;
        if (!importApi) {
          return problem("notFound", "Not found");
        }
        const gate = loopbackGate(req, url, rpcToken);
        if (gate) {
          return gate;
        }
        const importUrl = new URL(req.url);
        importUrl.pathname = "/__studio/import-site";
        const importRes = await handleImportApi(req, importUrl, importApi);
        if (importRes) {
          return importRes;
        }
      }

      // 3. Studio assets under the non-colliding /__studio__/ namespace.
      if (normPath.startsWith("/__studio__/")) {
        const assetRel = normPath.slice("/__studio__/".length);
        const assetPath = resolve(studioDir, `.${sep}${assetRel}`);
        const res = await serveContained(assetPath, studioDir);
        if (res) {
          // Never leak the tokened URL cross-origin via Referer, while keeping same-origin requests
          // Normal. MUST be `same-origin`, not `no-referrer`: under `no-referrer` Chromium serializes
          // The Origin header of the canvas iframe's own same-origin POSTs as `null` (Fetch spec
          // Origin-serialization respects referrer policy), which fails originIsLoopbackOrAbsent and
          // Self-403s /__jx_resolve__ + /__jx_server__ from the very document this server serves.
          const headers = new Headers(res.headers);
          headers.set("Referrer-Policy", "same-origin");
          return new Response(res.body, { headers, status: res.status });
        }
        return problem("notFound", "Not found");
      }

      // 4. Resolve the session (fail-closed).
      const session = resolveSession(winId);
      if (!session) {
        return problem("notFound", "Unknown window");
      }
      const root = session.projectRoot;
      if (!root) {
        return problem("notFound", "No project");
      }

      /*
       * 4b. Extension server mounts (/_jx/data etc.) — registry-driven, same wire contract as the
       *     generated site worker and the dev server (specs/extensions.md §11).
       *
       *     Gated on **Origin/Host and Fetch Metadata, not the token**, and the distinction is the
       *     point: these are fetched by the canvas iframe's own page, whose requests carry no
       *     `?token=` — a page cannot rewrite the URLs its own content asks for. So the token is
       *     the wrong instrument here and the origin check is the right one. The policy is
       *     `embeddable` because that iframe is cross-origin by construction.
       */
      if (normPath.startsWith("/_jx/")) {
        const gate = originHostGate(req, "embeddable");
        if (gate) {
          return gate;
        }
        const mountRes = await handleJxMounts(req, url, root);
        if (mountRes) {
          return mountRes;
        }
      }

      // 5. Privileged HTTP routes (RCE-capable: dynamic import()). Gate with token + loopback
      //    Origin/Host BEFORE dispatch.
      if (
        (normPath === "/__jx_resolve__" || normPath === "/__jx_server__") &&
        req.method === "POST"
      ) {
        const gate = loopbackGate(req, url, rpcToken);
        if (gate) {
          return gate;
        }
        if (normPath === "/__jx_resolve__") {
          return handleResolve(req, root, root);
        }
        return handleServerFunction(req, root);
      }

      /*
       * 6. Project files at natural URLs, including extension asset mounts (§8.5) — that is what
       *    lets a canvas preview show an image a content entry references relative to itself.
       *
       *    `embeddable`, for the same reason as the mounts: these ARE the canvas iframe's
       *    subresources, and a cross-origin iframe's images arrive `cross-site`.
       */
      const staticGate = originHostGate(req, "embeddable");
      if (staticGate) {
        return staticGate;
      }
      const storeRes = await serveStoreFile(url, root);
      if (storeRes) {
        return storeRes;
      }
      const fileRes = await serveProjectFile(normPath, root, await projectAssetMounts(root));
      if (fileRes) {
        return withProjectMediaType(fileRes, root, normPath);
      }

      // 7. npm bare specifiers via node_modules (on-demand bundle, mirrors server.ts).
      const resolved = resolveProjectNpmPath(root, normPath);
      if (resolved) {
        if (!bundleCache.has(resolved)) {
          try {
            bundleCache.set(
              resolved,
              await bundleToString(resolved, { minify: false, target: "browser" }),
            );
          } catch (error) {
            console.error("Bundle failed for", resolved, error);
          }
        }
        const bundled = bundleCache.get(resolved);
        if (bundled) {
          return new Response(bundled, {
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
      }

      /* 8. The project's BUILT SITE is not served here — see the same note in `server.ts`. This
         server's paths mean the project's SOURCES, and a built page means its own output by the
         very same paths; `site-preview.ts` gives that output its own origin, which is what
         `View: Open in Browser` opens. */
      return problem("notFound", "Not found");
    },

    websocket: {
      open(ws) {
        sockets.add(ws);
        closeListeners.set(ws, []);
        socketSerial += 1;
        socketIds.set(ws, socketSerial);
      },
      close(ws) {
        sockets.delete(ws);
        const listeners = closeListeners.get(ws) ?? [];
        closeListeners.delete(ws);
        for (const listener of listeners) {
          try {
            listener();
          } catch (error) {
            console.error("[project-server] a close listener failed:", error);
          }
        }
      },
      async message(ws, raw) {
        let msg: RpcRequestFrame;
        try {
          /* SAFETY: trust boundary. A binary frame decodes as UTF-8, exactly as JSON.parse's own
             string coercion would, and the parse yields a JSON value. The only client on this
             token-gated socket is the shell's RPC transport, which sends `{ id, method, params }`;
             a frame that breaks that finds no handler under its `method` and is answered with an
             error (a `null` frame throws in this callback, as it always has). */
          msg = JSON.parse(raw.toString()) as RpcRequestFrame;
        } catch {
          ws.send(JSON.stringify({ error: "Invalid JSON", id: 0 }));
          return;
        }

        /*
         * The keepalive, answered AHEAD of the session lookup.
         *
         * A ping's whole job is to prove the socket is alive, and that is a fact about the socket,
         * not about which project a window is bound to. Behind the lookup it would be refused —
         * and close the socket — in exactly the states where staying connected matters most: a
         * window mid-re-root, or one whose session was torn down and rebuilt. The shell sends one
         * every 30s because this server's idle timeout is 120s and a studio can be quiet for far
         * longer than that (a site import runs for minutes over a separate HTTP stream and touches
         * this socket not at all).
         */
        if (msg.method === "__ping") {
          ws.send(JSON.stringify({ id: msg.id, result: null }));
          return;
        }

        // Re-resolve the session FRESH each message (fail-closed for Phase 7 multi-window).
        const session = resolveSession(ws.data.winId);
        if (!session) {
          ws.send(JSON.stringify({ error: "Unknown window", id: msg.id }));
          ws.close();
          return;
        }

        const handler = session.handlers[msg.method];
        if (!handler) {
          ws.send(JSON.stringify({ error: `Unknown method: ${msg.method}`, id: msg.id }));
          return;
        }

        const replied: (() => void)[] = [];
        try {
          const result = await handler(msg.params, connectionFor(ws, replied));
          ws.send(JSON.stringify({ id: msg.id, result: result ?? null }));
          for (const listener of replied) {
            try {
              listener();
            } catch (error) {
              console.error("[project-server] an after-reply listener failed:", error);
            }
          }
        } catch (error: unknown) {
          ws.send(
            JSON.stringify({
              error: error instanceof Error ? error.message : String(error),
              id: msg.id,
              ...(error instanceof RpcProblemError && { problem: error.problem }),
            }),
          );
        }
      },
    },
  });

  const boundHost = hostname.includes(":") ? `[${hostname}]` : hostname;
  const url = `http://${boundHost}:${server.port}`;
  const wsUrl = `ws://${boundHost}:${server.port}`;
  const canvasUrl = `${url}/__studio__/canvas.html`;

  return {
    server,
    url,
    wsUrl,
    rpcToken,
    canvasUrl,
    authorizer,
    push: (method, params, winId) => {
      const frame = JSON.stringify(params === undefined ? { method } : { method, params });
      let delivered = 0;
      for (const ws of sockets) {
        if (winId !== undefined && winId !== null && ws.data.winId !== winId) {
          continue;
        }
        try {
          ws.send(frame);
          delivered += 1;
        } catch {
          // A socket that closed between the iteration and the send is simply not a recipient.
        }
      }
      return delivered;
    },
    stop: () => {
      // Abandon outstanding sign-ins first: their callbacks can no longer arrive.
      authorizer.stop();
      void server.stop(true);
    },
  };
}
