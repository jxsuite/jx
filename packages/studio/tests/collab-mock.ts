/**
 * In-memory collab provider for studio tests: a hub holds one "server" Y.Doc per path; every handle
 * wires bidirectional updates and awareness to it, no sockets involved. Mirrors the real provider
 * contract (whenSynced, identity from hello, flush, onStatus/onReset, destroy).
 */

import * as Y from "yjs";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import type {
  CollabConflict,
  CollabHandle,
  CollabIdentity,
  CollabStatus,
} from "@jxsuite/collab/provider";
import { isString } from "@jxsuite/schema/guards";
import { sourceText } from "@jxsuite/collab";
import type { JxMutableNode } from "@jxsuite/schema/types";

/** A `div` holding one paragraph that reads "Hello". */
export const HELLO_DOC: JxMutableNode = {
  children: [{ tagName: "p", textContent: "Hello" }],
  tagName: "div",
};

/** A `div` holding one paragraph that reads "Base". */
export const BASE_DOC: JxMutableNode = {
  children: [{ tagName: "p", textContent: "Base" }],
  tagName: "div",
};

/**
 * The element child at `index`, failing the test with a named error when the document does not have
 * one there (no children list, a repeater in its place, an index past the end, or a text child).
 */
export function childNode(node: JxMutableNode, index: number): JxMutableNode {
  const child = Array.isArray(node.children) ? node.children[index] : undefined;
  if (child === undefined || isString(child)) {
    throw new TypeError(`expected an element child at index ${index}`);
  }
  return child;
}

interface Connection {
  doc: Y.Doc;
  awareness: Awareness;
  statusCbs: Set<(status: CollabStatus) => void>;
  resetCbs: Set<(cause?: "away") => void>;
  dirtyCbs: Set<(dirty: boolean) => void>;
  conflictCbs: Set<(conflict: CollabConflict) => void>;
  dirty: boolean;
  destroyed: boolean;
}

/**
 * The origin a transaction on a mock Y.Doc carries: a string tag (a Jx writer's tag, or
 * `"mock-hub"` for an update the hub relayed), the {@link Connection} that pushed an update to the
 * server doc, the session's `Y.UndoManager` replaying an undo or redo, or `null` for an untagged
 * transaction.
 */
type MockDocOrigin = Connection | string | Y.UndoManager | null;

export interface MockCollabHub {
  capability: (docPath: string) => Promise<CollabHandle | null>;
  /** The hub-side authoritative doc for a path (created on first open). */
  serverDoc: (path: string) => Y.Doc;
  /**
   * Fire a doc-reset for every live handle on this path (fresh server doc next open). `"away"` is
   * the cause a reconnect that found the history replaced reports.
   */
  reset: (path: string, cause?: "away") => void;
  /** Push a connection status to every live handle on this path. */
  setStatus: (path: string, status: CollabStatus) => void;
  /** Broadcast a room-level dirty state to every live handle on this path (simulates the server). */
  setDirty: (path: string, dirty: boolean) => void;
  /** Refuse the room's save on this path: every live handle hears `doc-conflict`. */
  conflict: (path: string, conflict: CollabConflict) => void;
  /** Paths flushed via handle.flush(), in order. */
  flushes: string[];
  /** What each flush named besides its path, `undefined` for a plain one, in order. */
  flushOptions: ({ baseHash?: string | null } | undefined)[];
  /**
   * Runs inside every flush, before it resolves, as the server's answer does: a test refuses the
   * save by calling {@link MockCollabHub.conflict} here, or reports it saved with `setDirty`.
   */
  onFlush: ((path: string, options?: { baseHash?: string | null }) => void) | null;
  /** Paths reverted via handle.revert(), in order. Each one resets the room, as the server does. */
  reverts: string[];
  /** Live handle count per path. */
  connectionCount: (path: string) => number;
}

export function createMockCollabHub(
  opts: {
    identity?: Partial<CollabIdentity>;
    /** Paths the provider refuses (capability resolves null). */
    refuse?: string[];
    /** Delay whenSynced forever (sync-timeout testing). */
    neverSync?: boolean;
    /**
     * The file's text a fresh room is seeded with, as the dev server seeds a room's source from the
     * file's bytes; `null` or absent leaves the shared text empty.
     */
    source?: (path: string) => string | null;
    /**
     * One `Awareness` for every handle the hub issues, as `createWsCollabConnection` has: there is
     * no relay between them, and a handle's `destroy` leaves it alive.
     */
    sharedAwareness?: boolean;
    /**
     * A reason a save of `path` fails with, or `null` to let it succeed: the handle's `flush`
     * records the path, then rejects with it, as a provider that could not write the file does.
     */
    flushError?: (path: string) => string | null;
  } = {},
): MockCollabHub {
  const servers = new Map<string, Y.Doc>();
  const connections = new Map<string, Set<Connection>>();
  const flushes: string[] = [];
  const flushOptions: MockCollabHub["flushOptions"] = [];
  const reverts: string[] = [];
  const refuse = new Set(opts.refuse);
  const shared = opts.sharedAwareness ? new Awareness(new Y.Doc()) : null;

  const identity: CollabIdentity = {
    color: "#4f9cf9",
    login: "octocat",
    permission: "write",
    ...opts.identity,
  };

  const serverDoc = (path: string): Y.Doc => {
    let doc = servers.get(path);
    if (!doc) {
      doc = new Y.Doc();
      servers.set(path, doc);
      const seeded = opts.source?.(path);
      if (seeded) {
        sourceText(doc).insert(0, seeded);
      }
    }
    return doc;
  };

  const connsFor = (path: string): Set<Connection> => {
    let set = connections.get(path);
    if (!set) {
      set = new Set();
      connections.set(path, set);
    }
    return set;
  };

  const capability = (docPath: string): Promise<CollabHandle | null> => {
    if (refuse.has(docPath)) {
      return Promise.resolve(null);
    }
    const server = serverDoc(docPath);
    const conns = connsFor(docPath);
    const conn: Connection = {
      awareness: shared ?? new Awareness(new Y.Doc()),
      destroyed: false,
      conflictCbs: new Set(),
      dirty: false,
      dirtyCbs: new Set(),
      doc: new Y.Doc(),
      resetCbs: new Set(),
      statusCbs: new Set(),
    };

    const clientListener = (update: Uint8Array, origin: MockDocOrigin) => {
      if (origin !== "mock-hub" && !conn.destroyed) {
        Y.applyUpdate(server, update, conn);
      }
    };
    const serverListener = (update: Uint8Array, origin: MockDocOrigin) => {
      if (origin !== conn && !conn.destroyed) {
        Y.applyUpdate(conn.doc, update, "mock-hub");
      }
    };
    conn.doc.on("update", clientListener);
    server.on("update", serverListener);

    /* Every awareness origin here is a string: "local" for `setLocalState`, "mock-hub" for what the
       hub relayed, a test's own tag, and y-protocols' "timeout" expiry. */
    const awarenessListener = (
      changes: { added: number[]; updated: number[]; removed: number[] },
      origin: string,
    ) => {
      if (origin === "mock-hub" || conn.destroyed || shared) {
        return;
      }
      const changed = [...changes.added, ...changes.updated, ...changes.removed];
      const update = encodeAwarenessUpdate(conn.awareness, changed);
      for (const other of conns) {
        if (other !== conn && !other.destroyed) {
          applyAwarenessUpdate(other.awareness, update, "mock-hub");
        }
      }
    };
    conn.awareness.on("update", awarenessListener);

    // Initial sync: adopt the server's current state.
    Y.applyUpdate(conn.doc, Y.encodeStateAsUpdate(server), "mock-hub");
    conns.add(conn);

    const handle: CollabHandle = {
      awareness: conn.awareness,
      destroy: () => {
        if (conn.destroyed) {
          return;
        }
        conn.destroyed = true;
        conn.doc.off("update", clientListener);
        server.off("update", serverListener);
        conn.awareness.off("update", awarenessListener);
        if (!shared) {
          conn.awareness.destroy();
        }
        conns.delete(conn);
      },
      doc: conn.doc,
      flush: (options) => {
        flushes.push(docPath);
        flushOptions.push(options);
        const failure = opts.flushError?.(docPath) ?? null;
        if (failure !== null) {
          return Promise.reject(new Error(failure));
        }
        hub.onFlush?.(docPath, options);
        return Promise.resolve();
      },
      identity: () => identity,
      onConflict: (cb) => {
        conn.conflictCbs.add(cb);
        return () => conn.conflictCbs.delete(cb);
      },
      onDirty: (cb) => {
        conn.dirtyCbs.add(cb);
        // Mirror the real provider: deliver the current state synchronously on subscribe.
        cb(conn.dirty);
        return () => conn.dirtyCbs.delete(cb);
      },
      onReset: (cb) => {
        conn.resetCbs.add(cb);
        return () => conn.resetCbs.delete(cb);
      },
      onStatus: (cb) => {
        conn.statusCbs.add(cb);
        return () => conn.statusCbs.delete(cb);
      },
      revert: () => {
        reverts.push(docPath);
        reset(docPath);
        return Promise.resolve();
      },
      whenSynced: opts.neverSync ? new Promise<void>(() => {}) : Promise.resolve(),
    };
    return Promise.resolve(handle);
  };

  function reset(path: string, cause?: "away"): void {
    servers.delete(path);
    // Detached copy: reset callbacks detach sessions, mutating the set mid-walk.
    const live = [...connsFor(path)];
    for (const conn of live) {
      for (const cb of conn.resetCbs) {
        cb(cause);
      }
    }
  }

  const hub: MockCollabHub = {
    capability,
    connectionCount: (path) => connsFor(path).size,
    flushOptions,
    flushes,
    onFlush: null,
    reset,
    reverts,
    serverDoc,
    conflict: (path, conflict) => {
      for (const conn of connsFor(path)) {
        for (const cb of conn.conflictCbs) {
          cb(conflict);
        }
      }
    },
    setDirty: (path, dirty) => {
      for (const conn of connsFor(path)) {
        conn.dirty = dirty;
        for (const cb of conn.dirtyCbs) {
          cb(dirty);
        }
      }
    },
    setStatus: (path, status) => {
      for (const conn of connsFor(path)) {
        for (const cb of conn.statusCbs) {
          cb(status);
        }
      }
    },
  };
  return hub;
}

/** Flush pending microtasks/timers so async attach flows settle. */
export async function settleCollab(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/**
 * Pump turns until `ready()` holds, then stop — for asserting that something DID happen.
 *
 * {@link settleCollab} counts turns, which is a guess about how many an async attach takes, and the
 * guess is machine-dependent: a disable-then-enable flip needs two turns on a developer's machine
 * and more than six on a CI runner, where exactly that assertion failed. The claim under test is
 * about the END STATE, so the wait is too — this returns the moment the state arrives.
 *
 * It still gives up rather than hanging, and deliberately does NOT throw: the caller's `expect` is
 * what should fail, because that names the state that never arrived. A wait that threw its own
 * timeout would replace a readable assertion with a stack trace.
 *
 * Use {@link settleCollab} for the opposite claim — you cannot wait for an absence, and a fixed
 * settle is the right tool for "give it every chance, then prove nothing happened".
 *
 * @param {() => boolean} ready - The state being waited for.
 * @param {number} [rounds] - How many turns to allow. Generous on purpose: the cost of a high bound
 *   is nothing when the predicate holds, and the cost of a low one is a test that fails on a loaded
 *   machine.
 */
export async function waitForCollab(ready: () => boolean, rounds = 60): Promise<void> {
  for (let i = 0; i < rounds && !ready(); i++) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}
