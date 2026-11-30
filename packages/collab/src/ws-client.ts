/**
 * The browser half of the wire envelope: one WebSocket per project, multiplexing every open
 * document. `createWsCollabConnection` owns the socket (jittered-backoff reconnect with wake
 * triggers, `reconnect.ts`; re-open of live docs on reconnect), the shared project-level Awareness,
 * and per-doc sync state; `openDoc(path)` hands out {@link CollabHandle}s for
 * `StudioPlatform.collab`.
 */

import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import { decodeFrame, encodeFrame } from "./envelope.ts";
import { createReconnectScheduler } from "./reconnect.ts";
import { COLLAB_SCHEMA_VERSION } from "./schema.ts";
import type { ReconnectPolicy } from "./reconnect.ts";
import type { CollabFrame, ControlMessage } from "./envelope.ts";
import type {
  CollabConflict,
  CollabHandle,
  CollabResetCause,
  CollabIdentity,
  CollabStatus,
} from "./provider.ts";

/**
 * Why an `openDoc` could not complete when the cause is a fault rather than a path no room serves
 * (collab.md §4): the promise rejects with this, and its message is written for the author.
 */
export class CollabOpenError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CollabOpenError";
    this.code = code;
  }
}

/** The refusal codes the client can phrase for the author; any other keeps the server's message. */
const REFUSAL_REASONS = new Map<string, string>([
  ["hydrate-failed", "The file could not be loaded for co-editing."],
  ["rate-limited", "The collaboration server is refusing new sessions for now."],
  ["too-large", "This file is too large for live collaboration."],
]);

/** The subset of the WebSocket API the connection uses (injectable for tests). */
export interface WsLike {
  binaryType: string;
  readyState: number;
  send: (data: Uint8Array) => void;
  close: () => void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface WsCollabConnectionOptions {
  /** The ws(s):// endpoint for this project's collab socket. */
  url: string;
  /**
   * Subprotocols to offer (`Sec-WebSocket-Protocol`), normally `negotiateCollab`'s `offer`.
   *
   * Left empty or undefined deliberately when the server advertised none: RFC 6455 §4.1 makes a
   * client that offers a subprotocol and receives no echo fail the connection, so an unconditional
   * offer would break collab against every server built before negotiation shipped. The caller
   * decides, from the capability probe, and `negotiate.ts` holds the reasoning.
   */
  protocols?: string[];
  /** WebSocket constructor override (tests, non-browser runtimes). */
  webSocketImpl?: new (url: string, protocols?: string[]) => WsLike;
  /**
   * Called when the server refuses a doc with content-not-loaded: hydrate the file over HTTP (which
   * caches it server-side) so the retry can seed. One retry per open.
   */
  hydratePath?: (path: string) => Promise<void>;
  /** Give up on an openDoc after this long (it rejects with a `CollabOpenError`). */
  openTimeoutMs?: number;
  /** Initial reconnect backoff window (`ReconnectPolicy.baseMs`: doubles to 30s, equal jitter). */
  reconnectDelayMs?: number;
  /**
   * Jitter source for the reconnect backoff (`ReconnectPolicy.random`). Tests pin it so a retry's
   * delay is exact; production leaves it to `Math.random`.
   */
  reconnectRandom?: () => number;
}

export interface WsCollabConnection {
  /**
   * Resolves a handle, `null` where no room serves the path (a binary file, a file the server
   * cannot read, a destroyed connection), and rejects with a `CollabOpenError` carrying the reason
   * when the open was tried and could not complete (collab.md §4).
   */
  openDoc: (path: string) => Promise<CollabHandle | null>;
  status: () => CollabStatus;
  destroy: () => void;
}

const WS_OPEN = 1;

/**
 * The origin a transaction on a handle's Y.Doc carries: a Jx writer's string tag (`"remote"` for an
 * update this connection applied off the wire), the `Y.UndoManager` replaying an undo or redo, or
 * `null` for an untagged transaction.
 */
type DocTransactionOrigin = string | Y.UndoManager | null;

interface PendingFlush {
  resolve: () => void;
  reject: (error: Error) => void;
}

interface DocEntry {
  doc: Y.Doc;
  epoch: number;
  opened: boolean;
  /**
   * True from the first `opened` until the entry is dropped; `onclose` never clears it, so the
   * `opened` answering a reconnect is compared against the epoch the document last held.
   */
  joined: boolean;
  synced: boolean;
  hydrated: boolean;
  resolveOpen: ((outcome: CollabOpenError | boolean) => void) | null;
  resolveSynced: () => void;
  whenSynced: Promise<void>;
  resetCbs: Set<(cause?: CollabResetCause) => void>;
  /** Flushes awaiting the server, oldest first: each `flush-ack` settles the first. */
  pendingFlush: PendingFlush[];
  /** Reverts awaiting the server: settled by its `revert-ack`, or by the reset it caused. */
  pendingRevert: Set<() => void>;
  handleDestroyed: boolean;
  /** Latest room-level dirty state from the server (survives reconnect on the same entry). */
  dirty: boolean;
  dirtyCbs: Set<(dirty: boolean) => void>;
  conflictCbs: Set<(conflict: CollabConflict) => void>;
}

export function createWsCollabConnection(options: WsCollabConnectionOptions): WsCollabConnection {
  /* SAFETY: a browser WebSocket does everything WsLike promises. The connection only sets
     `binaryType`, reads `readyState`, sends a Uint8Array, closes, and assigns its own handlers,
     which ignore the Event they are given and read only `data` off a MessageEvent. The declared
     types differ only in the DOM handler signatures' `this` and event parameters. */
  const WebSocketCtor =
    options.webSocketImpl ??
    (globalThis.WebSocket as new (url: string, protocols?: string[]) => WsLike);
  const openTimeoutMs = options.openTimeoutMs ?? 10_000;
  const docs = new Map<string, DocEntry>();
  const statusCbs = new Set<(status: CollabStatus) => void>();
  const awarenessDoc = new Y.Doc();
  const awareness = new Awareness(awarenessDoc);
  /* Clear the constructor's implicit {} state: it sits at clock 0, which applyAwarenessUpdate on
     the receiving side can never apply (currClock 0 < clock 0 is false) — publishing it would
     poison the server's controlled-id tracking. Real state arrives via setLocalState (clock ≥ 2). */
  awareness.setLocalState(null);

  let socket: WsLike | null = null;
  let identity: CollabIdentity | null = null;
  let status: CollabStatus = "connecting";
  let destroyed = false;

  const setStatus = (next: CollabStatus) => {
    if (status === next) {
      return;
    }
    status = next;
    for (const cb of statusCbs) {
      cb(next);
    }
  };

  const sendFrame = (frame: CollabFrame) => {
    if (socket && socket.readyState === WS_OPEN) {
      try {
        socket.send(encodeFrame(frame));
      } catch {
        // The close handler owns recovery.
      }
    }
  };

  const sendOpen = (path: string) => {
    sendFrame({
      message: { path, schemaVersion: COLLAB_SCHEMA_VERSION, type: "open" },
      type: "control",
    });
  };

  // Local awareness changes always go to the wire (queued sends drop; awareness self-heals on
  // Reconnect via the full-state re-publish below).
  awareness.on(
    "update",
    /* Every awareness origin is a string: "remote" for what came off the wire, "local" for
       `setLocalState`, "destroy" for the teardown removal, and "timeout" for y-protocols' expiry. */
    (changes: { added: number[]; updated: number[]; removed: number[] }, origin: string) => {
      if (origin === "remote") {
        return;
      }
      const changed = [...changes.added, ...changes.updated, ...changes.removed];
      sendFrame({ body: encodeAwarenessUpdate(awareness, changed), type: "awareness" });
    },
  );

  const handleControl = (message: ControlMessage) => {
    switch (message.type) {
      case "hello": {
        const next: CollabIdentity = {
          color: message.color,
          login: message.login,
          permission: message.permission,
        };
        if (message.name !== undefined) {
          next.name = message.name;
        }
        if (message.avatarUrl !== undefined) {
          next.avatarUrl = message.avatarUrl;
        }
        identity = next;
        return;
      }
      case "opened": {
        const entry = docs.get(message.path);
        if (!entry) {
          return;
        }
        if (entry.joined && entry.epoch !== message.epoch) {
          /* The doc's history moved while we were away: this handle is dead. The host subscribed this
             connection before answering, and nothing else unsubscribes it. */
          sendFrame({ path: message.path, type: "doc-close" });
          fireReset(message.path, entry, "away");
          return;
        }
        entry.epoch = message.epoch;
        entry.opened = true;
        entry.joined = true;
        entry.resolveOpen?.(true);
        entry.resolveOpen = null;
        // Client-initiated step1 (mirrors y-websocket): fetch the server's state.
        const body = encoding.createEncoder();
        syncProtocol.writeSyncStep1(body, entry.doc);
        sendFrame({
          body: encoding.toUint8Array(body),
          epoch: entry.epoch,
          path: message.path,
          type: "doc-sync",
        });
        return;
      }
      case "doc-reset": {
        const entry = docs.get(message.path);
        if (entry) {
          fireReset(message.path, entry);
        }
        return;
      }
      case "revert-ack": {
        const entry = docs.get(message.path);
        if (entry) {
          settleReverts(entry);
        }
        return;
      }
      case "flush-ack": {
        const entry = docs.get(message.path);
        const waiting = entry?.pendingFlush.shift();
        if (waiting) {
          if (message.error === undefined) {
            waiting.resolve();
          } else {
            waiting.reject(new Error(message.error));
          }
        }
        return;
      }
      case "doc-dirty": {
        const entry = docs.get(message.path);
        if (entry) {
          entry.dirty = message.dirty;
          for (const cb of entry.dirtyCbs) {
            cb(message.dirty);
          }
        }
        return;
      }
      case "doc-conflict": {
        const entry = docs.get(message.path);
        if (entry) {
          for (const cb of entry.conflictCbs) {
            cb({ diskHash: message.diskHash, docId: message.docId });
          }
        }
        return;
      }
      case "error": {
        if (!message.path) {
          return;
        }
        const entry = docs.get(message.path);
        if (!entry) {
          return;
        }
        if (message.code === "content-not-loaded" && options.hydratePath && !entry.hydrated) {
          entry.hydrated = true;
          void options.hydratePath(message.path).then(
            () => sendOpen(message.path!),
            () => {
              entry.resolveOpen?.(
                new CollabOpenError(
                  "hydrate-failed",
                  "The file could not be loaded for co-editing.",
                ),
              );
              entry.resolveOpen = null;
            },
          );
          return;
        }
        if (!entry.opened && entry.resolveOpen === null) {
          /* The re-open of a live handle was refused: its room is gone for good, and the host never
             subscribed it, so no `doc-close` follows. The reset re-attaches and shows why (collab.md
             §4, §5). */
          fireReset(message.path, entry);
          return;
        }
        if (!entry.opened) {
          /* A path no room serves is `null`; any other refusal is a fault the author is told about. */
          entry.resolveOpen?.(
            message.code === "binary-file" || message.code === "content-not-loaded"
              ? false
              : new CollabOpenError(
                  message.code,
                  REFUSAL_REASONS.get(message.code) ?? message.message,
                ),
          );
          entry.resolveOpen = null;
        }
        break;
      }
      default: {
        break;
      }
    }
  };

  const handleDocSync = (path: string, epoch: number, body: Uint8Array) => {
    const entry = docs.get(path);
    if (!entry || !entry.opened || entry.epoch !== epoch) {
      return;
    }
    const decoder = decoding.createDecoder(body);
    const reply = encoding.createEncoder();
    const messageType = syncProtocol.readSyncMessage(decoder, reply, entry.doc, "remote");
    if (encoding.length(reply) > 0) {
      sendFrame({ body: encoding.toUint8Array(reply), epoch, path, type: "doc-sync" });
    }
    if (messageType === syncProtocol.messageYjsSyncStep2 && !entry.synced) {
      entry.synced = true;
      entry.resolveSynced();
    }
  };

  const settleReverts = (entry: DocEntry) => {
    for (const resolve of entry.pendingRevert) {
      resolve();
    }
    entry.pendingRevert.clear();
  };

  /** Reject every save still waiting on the server: no answer can arrive for it now. */
  const settleFlushes = (entry: DocEntry, reason: string) => {
    const waiting = entry.pendingFlush.splice(0);
    for (const flush of waiting) {
      flush.reject(new Error(reason));
    }
  };

  const fireReset = (path: string, entry: DocEntry, cause?: CollabResetCause) => {
    docs.delete(path);
    settleFlushes(entry, "The document was reset before the save was confirmed.");
    entry.resolveOpen?.(false);
    entry.resolveOpen = null;
    // The reset is what a revert asked for, whether or not its acknowledgement follows.
    settleReverts(entry);
    for (const cb of entry.resetCbs) {
      cb(cause);
    }
    entry.doc.destroy();
  };

  /* No `destroyed` guard here: the only callers are the first connect below and the scheduler, and
     `destroy()` disposes the scheduler, whose timer re-checks that before it calls back. */
  const connect = () => {
    setStatus("connecting");
    /* Re-offered on every reconnect: a socket that comes back after the server was restarted must
       negotiate again, and the offer is a property of this client's envelope, not of one socket. */
    const offer = options.protocols;
    const ws =
      offer === undefined || offer.length === 0
        ? new WebSocketCtor(options.url)
        : new WebSocketCtor(options.url, offer);
    socket = ws;
    ws.binaryType = "arraybuffer";
    /* Each connect() builds a FRESH socket; single-assignment handlers are the point (and keep
       the injectable WsLike test surface minimal). */
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    ws.onopen = () => {
      reconnect.opened();
      setStatus("connected");
      // Re-open every live doc and re-publish our awareness state.
      for (const path of docs.keys()) {
        sendOpen(path);
      }
      const local = awareness.getLocalState();
      if (local !== null) {
        sendFrame({
          body: encodeAwarenessUpdate(awareness, [awareness.clientID]),
          type: "awareness",
        });
      }
    };
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    ws.onmessage = (event) => {
      const raw = event.data;
      const data =
        raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw instanceof Uint8Array ? raw : null;
      if (!data) {
        return;
      }
      let frame: CollabFrame;
      try {
        frame = decodeFrame(data);
      } catch {
        return;
      }
      switch (frame.type) {
        case "control": {
          handleControl(frame.message);
          return;
        }
        case "doc-sync": {
          handleDocSync(frame.path, frame.epoch, frame.body);
          return;
        }
        case "awareness": {
          applyAwarenessUpdate(awareness, frame.body, "remote");
          break;
        }
        default: {
          break;
        }
      }
    };
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    ws.onclose = () => {
      if (destroyed) {
        return;
      }
      setStatus("offline");
      for (const entry of docs.values()) {
        entry.opened = false;
        settleFlushes(entry, "The connection closed before the save was confirmed.");
      }
      reconnect.scheduleRetry();
    };
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    ws.onerror = () => {
      // The close handler follows and owns retry.
    };
  };
  const policy: ReconnectPolicy = {};
  if (options.reconnectDelayMs !== undefined) {
    policy.baseMs = options.reconnectDelayMs;
  }
  if (options.reconnectRandom !== undefined) {
    policy.random = options.reconnectRandom;
  }
  const reconnect = createReconnectScheduler(connect, policy);
  connect();

  return {
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      reconnect.dispose();
      removeAwarenessStates(awareness, [awareness.clientID], "destroy");
      awareness.destroy();
      awarenessDoc.destroy();
      for (const [path, entry] of docs) {
        settleFlushes(entry, "The document was closed before the save was confirmed.");
        entry.resolveOpen?.(false);
        entry.doc.destroy();
        docs.delete(path);
      }
      socket?.close();
    },

    async openDoc(path: string): Promise<CollabHandle | null> {
      if (destroyed) {
        return null;
      }
      const existing = docs.get(path);
      if (existing && !existing.handleDestroyed) {
        throw new CollabOpenError(
          "already-open",
          "This document is already open on this connection.",
        );
      }
      let resolveSynced: () => void = () => {};
      const whenSynced = new Promise<void>((resolve) => {
        resolveSynced = resolve;
      });
      const entry: DocEntry = {
        conflictCbs: new Set(),
        dirty: false,
        dirtyCbs: new Set(),
        doc: new Y.Doc(),
        epoch: 0,
        handleDestroyed: false,
        hydrated: false,
        joined: false,
        opened: false,
        pendingFlush: [],
        pendingRevert: new Set(),
        resetCbs: new Set(),
        resolveOpen: null,
        resolveSynced,
        synced: false,
        whenSynced,
      };
      docs.set(path, entry);

      // Local doc updates go to the wire (unless they came FROM the wire).
      entry.doc.on("update", (update: Uint8Array, origin: DocTransactionOrigin) => {
        if (origin === "remote" || !entry.opened) {
          return;
        }
        const body = encoding.createEncoder();
        syncProtocol.writeUpdate(body, update);
        sendFrame({
          body: encoding.toUint8Array(body),
          epoch: entry.epoch,
          path,
          type: "doc-sync",
        });
      });

      const outcome = await new Promise<CollabOpenError | boolean>((resolve) => {
        entry.resolveOpen = resolve;
        const timer = setTimeout(() => {
          entry.resolveOpen = null;
          resolve(
            status === "connected"
              ? new CollabOpenError("open-timeout", "The collaboration server did not answer.")
              : new CollabOpenError("unreachable", "Could not reach the collaboration server."),
          );
        }, openTimeoutMs);
        entry.resolveOpen = (ok) => {
          clearTimeout(timer);
          resolve(ok);
        };
        sendOpen(path);
      });
      if (outcome !== true) {
        if (docs.get(path) === entry) {
          docs.delete(path);
        }
        entry.doc.destroy();
        if (outcome instanceof CollabOpenError) {
          throw outcome;
        }
        return null;
      }

      const handle: CollabHandle = {
        awareness,
        destroy: () => {
          if (entry.handleDestroyed) {
            return;
          }
          entry.handleDestroyed = true;
          settleFlushes(entry, "The document was closed before the save was confirmed.");
          if (docs.get(path) === entry) {
            docs.delete(path);
            sendFrame({ path, type: "doc-close" });
          }
          entry.doc.destroy();
        },
        doc: entry.doc,
        flush: (flushOptions) =>
          new Promise<void>((resolve, reject) => {
            if (socket?.readyState !== WS_OPEN || !entry.opened) {
              reject(new Error("The collaboration server is not connected, so nothing was saved."));
              return;
            }
            if (docs.get(path) !== entry) {
              reject(new Error("This document is no longer shared, so nothing was saved."));
              return;
            }
            entry.pendingFlush.push({ reject, resolve });
            const baseHash = flushOptions?.baseHash;
            sendFrame({
              message:
                baseHash === undefined
                  ? { path, type: "flush" }
                  : { baseHash, path, type: "flush" },
              type: "control",
            });
          }),
        identity: () => identity,
        onConflict: (cb) => {
          entry.conflictCbs.add(cb);
          return () => entry.conflictCbs.delete(cb);
        },
        onDirty: (cb) => {
          entry.dirtyCbs.add(cb);
          // Deliver current state synchronously: the server's open-handshake `doc-dirty` may have
          // Already landed before the caller subscribes, and it must not miss the initial value.
          cb(entry.dirty);
          return () => entry.dirtyCbs.delete(cb);
        },
        onReset: (cb) => {
          entry.resetCbs.add(cb);
          return () => entry.resetCbs.delete(cb);
        },
        onStatus: (cb) => {
          statusCbs.add(cb);
          return () => statusCbs.delete(cb);
        },
        revert: () =>
          new Promise<void>((resolve) => {
            entry.pendingRevert.add(resolve);
            sendFrame({ message: { path, type: "revert" }, type: "control" });
          }),
        whenSynced: entry.whenSynced,
      };
      return handle;
    },

    status: () => status,
  };
}
