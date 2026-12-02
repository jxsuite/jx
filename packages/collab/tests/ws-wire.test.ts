/* oxlint-disable eslint/max-classes-per-file */
/**
 * Host + client wired over an in-memory socket pair (no network): the full envelope contract —
 * seed-before-sync, two-client convergence, awareness relay, read-only enforcement, flush ack,
 * doc-reset epochs, and reconnect resync.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { createCollabHost } from "../src/ws-room.ts";
import type { CollabHost } from "../src/ws-room.ts";
import { CollabOpenError, createWsCollabConnection } from "../src/ws-client.ts";
import type { WsCollabConnection, WsLike } from "../src/ws-client.ts";
import { encodeFrame } from "../src/envelope.ts";
import type { CollabConflict, CollabIdentity } from "../src/provider.ts";
import { applyDocOpsToY, LOCAL_ORIGIN } from "../src/op-bridge.ts";
import {
  seedStructure,
  sourceText,
  structureMap,
  updateSourceText,
  yDocToJson,
} from "../src/schema.ts";

/** In-memory WebSocket wired straight into a host connection, with async delivery. */
class LoopbackSocket implements WsLike {
  binaryType = "arraybuffer";
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  private hostConn: { handleMessage: (data: Uint8Array) => void; close: () => void } | null = null;

  constructor(host: CollabHost, identity: CollabIdentity, registry: LoopbackSocket[]) {
    registry.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) {
        return;
      }
      this.hostConn = host.connect(
        {
          close: () => this.dropFromServer(),
          send: (data) => {
            const copy = new Uint8Array(data);
            queueMicrotask(() => {
              if (this.readyState === 1) {
                this.onmessage?.({ data: copy.buffer });
              }
            });
          },
        },
        identity,
      );
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: Uint8Array): void {
    const copy = new Uint8Array(data);
    queueMicrotask(() => this.hostConn?.handleMessage(copy));
  }

  close(): void {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    this.hostConn?.close();
    this.onclose?.();
  }

  /** Server-side drop (simulates a network cut the client did not ask for). */
  dropFromServer(): void {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    this.onclose?.();
  }
}

/** The `CollabOpenError` an open rejects with, or null when it resolved. */
async function openError(
  connection: WsCollabConnection,
  path: string,
): Promise<CollabOpenError | null> {
  try {
    await connection.openDoc(path);
  } catch (error_) {
    return error_ instanceof CollabOpenError ? error_ : null;
  }
  return null;
}

async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/** One constructor per (host, identity) pair, matching the webSocketImpl contract. */
function socketImplFor(
  host: CollabHost,
  identity: CollabIdentity,
  sockets: LoopbackSocket[],
): new (url: string) => WsLike {
  return socketImplVia(() => host, identity, sockets);
}

/** The same, reading the host at each connection so a restart can swap it. */
function socketImplVia(
  host: () => CollabHost,
  identity: CollabIdentity,
  sockets: LoopbackSocket[],
): new (url: string) => WsLike {
  return class extends LoopbackSocket {
    constructor() {
      super(host(), identity, sockets);
    }
  };
}

interface Fixture {
  host: CollabHost;
  files: Map<string, string>;
  flushes: string[];
  /** What each flush named besides its path, `undefined` for a plain one. */
  flushOptions: ({ baseHash?: string | null } | undefined)[];
  emptied: string[];
  connect: (identity?: Partial<CollabIdentity>, reconnectDelayMs?: number) => WsCollabConnection;
  /** Destroy the host and build another over the same files, as a server restart does. */
  restart: () => void;
  sockets: LoopbackSocket[];
}

const cleanups: (() => void)[] = [];

function fixture(onFlush?: (path: string) => Promise<void> | void): Fixture {
  return fixtureWith({}, onFlush);
}

function fixtureWith(
  refusals: Record<string, string> = {},
  onFlush?: (path: string) => Promise<void> | void,
): Fixture {
  const files = new Map<string, string>([["pages/index.json", `{"tagName":"div"}`]]);
  const flushes: string[] = [];
  const flushOptions: Fixture["flushOptions"] = [];
  const emptied: string[] = [];
  const sockets: LoopbackSocket[] = [];
  const hostOptions = {
    loadSource: (path: string) => Promise.resolve(files.get(path) ?? null),
    onEmpty: (path: string) => {
      emptied.push(path);
    },
    onFlush: (path: string, options?: { baseHash?: string | null }) => {
      flushes.push(path);
      flushOptions.push(options);
      return onFlush?.(path);
    },
    rejectPath: (path: string) => refusals[path] ?? (path.endsWith(".png") ? "binary-file" : null),
  };
  const current = { host: createCollabHost(hostOptions) };
  const connect = (identity: Partial<CollabIdentity> = {}, reconnectDelayMs?: number) => {
    const options: Parameters<typeof createWsCollabConnection>[0] = {
      openTimeoutMs: 1000,
      url: "ws://loopback",
      webSocketImpl: socketImplVia(
        () => current.host,
        { color: "#4f9cf9", login: "octocat", permission: "write", ...identity },
        sockets,
      ),
    };
    if (reconnectDelayMs !== undefined) {
      options.reconnectDelayMs = reconnectDelayMs;
      options.reconnectRandom = () => 1;
    }
    const connection = createWsCollabConnection(options);
    cleanups.push(() => connection.destroy());
    return connection;
  };
  cleanups.push(() => current.host.destroy());
  const fx: Fixture = {
    connect,
    emptied,
    files,
    flushOptions,
    flushes,
    get host() {
      return current.host;
    },
    restart: () => {
      current.host.destroy();
      current.host = createCollabHost(hostOptions);
    },
    sockets,
  };
  return fx;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

/** The message a promise rejects with, or "" when it does not reject. */
async function rejectionOf(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

describe("open + seed", () => {
  test("a handle syncs the server-seeded source and hello identity", async () => {
    const fx = fixture();
    const connection = fx.connect();
    const handle = await connection.openDoc("pages/index.json");
    expect(handle).not.toBeNull();
    await handle!.whenSynced;
    expect(sourceText(handle!.doc).toString()).toBe(`{"tagName":"div"}`);
    expect(handle!.identity()?.login).toBe("octocat");
    expect(handle!.identity()?.permission).toBe("write");
  });

  test("a file the server cannot read resolves null: no room serves it", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/absent.json");
    expect(handle).toBeNull();
  });

  test("a refusal before opened rejects with its code and a sentence", async () => {
    const fx = fixtureWith({ "pages/big.json": "too-large", "pages/odd.json": "odd-code" });
    const connection = fx.connect();
    const big = await openError(connection, "pages/big.json");
    expect(big).not.toBeNull();
    expect(big?.code).toBe("too-large");
    expect(big?.message).toBe("This file is too large for live collaboration.");
    const odd = await openError(connection, "pages/odd.json");
    expect(odd?.code).toBe("odd-code");
    expect(odd?.message).toBe("Refused: odd-code");
  });

  test("a binary path resolves null: no room serves it", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("assets/logo.png");
    expect(handle).toBeNull();
  });

  test("content-not-loaded hydrates once and retries", async () => {
    const fx = fixture();
    const connection = createWsCollabConnection({
      hydratePath: (path) => {
        fx.files.set(path, "hydrated!");
        return Promise.resolve();
      },
      openTimeoutMs: 1000,
      url: "ws://loopback",
      webSocketImpl: socketImplFor(
        fx.host,
        { color: "#fff", login: "octocat", permission: "write" },
        fx.sockets,
      ),
    });
    cleanups.push(() => connection.destroy());
    const handle = await connection.openDoc("pages/lazy.json");
    expect(handle).not.toBeNull();
    await handle!.whenSynced;
    expect(sourceText(handle!.doc).toString()).toBe("hydrated!");
  });
});

describe("two clients", () => {
  test("structure edits converge across two connections", async () => {
    const fx = fixture();
    const a = await fx.connect().openDoc("pages/index.json");
    const b = await fx.connect().openDoc("pages/index.json");
    await a!.whenSynced;
    await b!.whenSynced;

    seedStructure(a!.doc, { children: [{ tagName: "p", textContent: "one" }], tagName: "div" });
    await settle();
    expect(yDocToJson(b!.doc)).toEqual(yDocToJson(a!.doc));

    applyDocOpsToY(
      b!.doc,
      [{ index: 1, node: { tagName: "aside" }, op: "insert-child", parentPath: [] }],
      LOCAL_ORIGIN,
    );
    await settle();
    expect(yDocToJson(a!.doc)).toEqual(yDocToJson(b!.doc));
    expect(yDocToJson(a!.doc).children).toHaveLength(2);
  });

  test("awareness states relay to the other connection and drop on close", async () => {
    const fx = fixture();
    const connA = fx.connect();
    const connB = fx.connect();
    const a = await connA.openDoc("pages/index.json");
    const b = await connB.openDoc("pages/index.json");
    await a!.whenSynced;
    await b!.whenSynced;

    a!.awareness.setLocalState({ focusedPath: "pages/index.json", user: { login: "octocat" } });
    await settle();
    const seenByB = [...b!.awareness.getStates().values()];
    expect(seenByB.some((s) => s["user"]?.login === "octocat")).toBe(true);

    connA.destroy();
    await settle();
    const afterClose = [...b!.awareness.getStates().entries()].filter(
      ([id]) => id !== b!.awareness.clientID,
    );
    expect(afterClose).toHaveLength(0);
  });

  test("read-only clients receive updates but cannot write", async () => {
    const fx = fixture();
    const writer = await fx.connect().openDoc("pages/index.json");
    const reader = await fx
      .connect({ login: "viewer", permission: "read" })
      .openDoc("pages/index.json");
    await writer!.whenSynced;
    await reader!.whenSynced;
    expect(reader!.identity()?.permission).toBe("read");

    seedStructure(writer!.doc, { tagName: "main" });
    await settle();
    expect(yDocToJson(reader!.doc)).toEqual(yDocToJson(writer!.doc));

    // The reader's write reaches its local doc but the server drops it.
    seedStructure(reader!.doc, { tagName: "hax" });
    reader!.doc.transact(() => {
      structureMap(reader!.doc).set("tagName", "hax");
    }, LOCAL_ORIGIN);
    await settle();
    expect(yDocToJson(writer!.doc).tagName).toBe("main");
  });
});

describe("lifecycle", () => {
  test("flush round-trips an ack", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    await handle!.flush();
    expect(fx.flushes).toEqual(["pages/index.json"]);
  });

  test("flush rejects with the server's reason", async () => {
    const fx = fixture(() => Promise.reject(new Error("Could not write pages/index.json: full")));
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    expect(await rejectionOf(handle!.flush())).toContain("Could not write pages/index.json: full");
  });

  test("flush while the socket is down rejects at once", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    fx.sockets[0]!.dropFromServer();
    expect(await rejectionOf(handle!.flush())).toContain("not connected");
  });

  test("a flush pending when the socket closes rejects", async () => {
    const fx = fixture(() => new Promise<void>(() => {}));
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    const pending = handle!.flush();
    await settle();
    fx.sockets[0]!.dropFromServer();
    expect(await rejectionOf(pending)).toContain("connection closed");
  });

  test("a flush pending when the document resets rejects, and the reset handle's next flush rejects at once", async () => {
    const fx = fixture(() => new Promise<void>(() => {}));
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    const pending = handle!.flush();
    await settle();
    fx.host.resetDoc("pages/index.json");
    expect(await rejectionOf(pending)).toContain("reset");
    expect(await rejectionOf(handle!.flush())).toContain("no longer shared");
  });

  test("destroying the handle or the connection rejects a pending flush", async () => {
    const fx = fixture(() => new Promise<void>(() => {}));
    const connection = fx.connect();
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    const byHandle = handle!.flush();
    await settle();
    handle!.destroy();
    expect(await rejectionOf(byHandle)).toContain("closed before the save");
    const again = await connection.openDoc("pages/index.json");
    await again!.whenSynced;
    const byConnection = again!.flush();
    await settle();
    connection.destroy();
    expect(await rejectionOf(byConnection)).toContain("closed before the save");
  });

  test("two flushes settle in order, each by its own ack", async () => {
    const releases: (() => void)[] = [];
    const fx = fixture(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    const settled: number[] = [];
    const first = handle!.flush().then(() => settled.push(1));
    const second = handle!.flush().then(() => settled.push(2));
    await settle();
    expect(releases).toHaveLength(1);
    releases[0]!();
    await first;
    await settle();
    expect(settled).toEqual([1]);
    releases[1]!();
    await second;
    expect(settled).toEqual([1, 2]);
  });

  test("markPersisted with the text written keeps a room edited meanwhile unsaved", async () => {
    const fx = fixture();
    const a = await fx.connect().openDoc("pages/index.json");
    const b = await fx.connect().openDoc("pages/index.json");
    await a!.whenSynced;
    await b!.whenSynced;
    const seen = { a: false, b: false };
    a!.onDirty((dirty) => {
      seen.a = dirty;
    });
    b!.onDirty((dirty) => {
      seen.b = dirty;
    });
    updateSourceText(a!.doc, `{"tagName":"div","a":1}`, "test");
    await settle();
    const captured = fx.host.sourceOf("pages/index.json")!;
    updateSourceText(a!.doc, `{"tagName":"div","a":2}`, "test");
    await settle();
    fx.host.markPersisted("pages/index.json", captured);
    await settle();
    expect(seen).toEqual({ a: true, b: true });
  });

  test("a flush can name the base the save replaces (project-state.md §6.1)", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    await handle!.flush({ baseHash: "sha256-disk" });
    await handle!.flush({ baseHash: null });
    await handle!.flush({});
    expect(fx.flushOptions).toEqual([{ baseHash: "sha256-disk" }, { baseHash: null }, undefined]);
  });

  test("a writer's revert resets the room for every subscriber; a reader's reverts nothing", async () => {
    const fx = fixture();
    const writer = await fx.connect().openDoc("pages/index.json");
    const peer = await fx.connect().openDoc("pages/index.json");
    const reader = await fx
      .connect({ login: "viewer", permission: "read" })
      .openDoc("pages/index.json");
    await Promise.all([writer!.whenSynced, peer!.whenSynced, reader!.whenSynced]);
    let resets = 0;
    const counted = () => {
      resets += 1;
    };
    for (const handle of [writer!, peer!, reader!]) {
      handle.onReset(counted);
    }
    // A reader is acknowledged, and nothing is discarded.
    await reader!.revert!();
    await settle();
    expect(resets).toBe(0);
    expect(fx.host.sourceOf("pages/index.json")).not.toBeNull();

    // The writer's revert resolves once its own handle was reset, with everyone else's.
    await writer!.revert!();
    await settle();
    expect(resets).toBe(3);
    expect(fx.host.sourceOf("pages/index.json")).toBeNull();
  });

  test("resetDoc bumps the epoch and fires onReset on subscribers", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    let resets = 0;
    handle!.onReset(() => {
      resets += 1;
    });

    fx.files.set("pages/index.json", "replaced externally");
    fx.host.resetDoc("pages/index.json");
    await settle();
    expect(resets).toBe(1);
    expect(fx.host.sourceOf("pages/index.json")).toBeNull();
  });

  test("closing the last handle empties the room for teardown", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    handle!.destroy();
    await settle();
    expect(fx.emptied).toEqual(["pages/index.json"]);
    expect(fx.host.subscriberCount("pages/index.json")).toBe(0);
    fx.host.destroyRoomIfEmpty("pages/index.json");
    expect(fx.host.sourceOf("pages/index.json")).toBeNull();
  });

  test("connection status reports and openDoc guards", async () => {
    const fx = fixture();
    const connection = fx.connect();
    expect(connection.status()).toBe("connecting");
    const handle = await connection.openDoc("pages/index.json");
    expect(connection.status()).toBe("connected");
    await handle!.whenSynced;

    // A second open of a live path is refused (one handle per doc per connection).
    const second = await openError(connection, "pages/index.json");
    expect(second?.code).toBe("already-open");

    // Socket errors are absorbed (the close handler owns recovery).
    fx.sockets[0]!.onerror?.();

    // Handle destroy is idempotent; a destroyed handle's path can be re-opened.
    handle!.destroy();
    handle!.destroy();
    const again = await connection.openDoc("pages/index.json");
    expect(again).not.toBeNull();

    connection.destroy();
    expect(await connection.openDoc("pages/index.json")).toBeNull();
    // Destroy is idempotent too.
    connection.destroy();
  });

  test("onReset / onStatus unsubscribe closures remove their callbacks", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    let resets = 0;
    let statuses = 0;
    const offReset = handle!.onReset(() => {
      resets += 1;
    });
    const offStatus = handle!.onStatus(() => {
      statuses += 1;
    });
    offReset();
    offStatus();

    // A doc-reset would fire onReset (see the resetDoc test above) — not after unsubscribing.
    fx.host.resetDoc("pages/index.json");
    await settle();
    // A server-side drop flips the status to "offline" — nobody is listening anymore.
    fx.sockets[0]!.dropFromServer();
    await settle();
    expect(resets).toBe(0);
    expect(statuses).toBe(0);
  });

  test("openDoc gives up after openTimeoutMs when the server never answers", async () => {
    // A "server" that accepts the socket but swallows every frame: the "open" control goes
    // Nowhere, so no "opened" reply can resolve the open — only the client-side timeout can.
    const silentHost: CollabHost = {
      conflict: () => {},
      connect: () => ({ close: () => {}, handleMessage: () => {} }),
      destroy: () => {},
      destroyRoomIfEmpty: () => {},
      markPersisted: () => {},
      resetDoc: () => {},
      sourceOf: () => null,
      subscriberCount: () => 0,
    };
    const connection = createWsCollabConnection({
      openTimeoutMs: 1,
      url: "ws://silent",
      webSocketImpl: socketImplFor(
        silentHost,
        { color: "#fff", login: "octocat", permission: "write" },
        [],
      ),
    });
    cleanups.push(() => connection.destroy());
    const error = await openError(connection, "pages/index.json");
    expect(error).not.toBeNull();
    expect(error?.code).toBe("open-timeout");
    expect(connection.status()).toBe("connected");
  });

  test("an open whose socket never connects rejects as unreachable", async () => {
    /* A socket that closes without ever opening: the LoopbackSocket's connect microtask sees a
       non-zero readyState and gives up, so the host never hears of it. */
    class DeadSocket extends LoopbackSocket {
      constructor() {
        super(fixture().host, { color: "#fff", login: "octocat", permission: "write" }, []);
        this.readyState = 3;
        queueMicrotask(() => this.onclose?.());
      }
    }
    const connection = createWsCollabConnection({
      openTimeoutMs: 20,
      url: "ws://dead",
      webSocketImpl: DeadSocket,
    });
    cleanups.push(() => connection.destroy());
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await openError(connection, "pages/index.json");
      expect(error?.code).toBe("unreachable");
    }
  });

  test("an 'opened' control at a different epoch resets the live handle", async () => {
    const fx = fixture();
    const connection = fx.connect();
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    let resets = 0;
    handle!.onReset(() => {
      resets += 1;
    });
    // The server re-announces the doc at a new epoch (its history moved while we were away):
    // The handle is dead and must reset rather than merge divergent histories.
    fx.sockets[0]!.onmessage?.({
      data: encodeFrame({
        message: { epoch: 777, path: "pages/index.json", type: "opened" },
        type: "control",
      }).buffer,
    });
    await settle();
    expect(resets).toBe(1);
    expect(fx.host.subscriberCount("pages/index.json")).toBe(0);
  });

  test("junk, unknown-path, and unhandled frames from the server are ignored", async () => {
    const fx = fixture();
    const connection = fx.connect();
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    const socket = fx.sockets[0]!;
    const inject = (frame: Parameters<typeof encodeFrame>[0]) => {
      socket.onmessage?.({ data: encodeFrame(frame).buffer });
    };

    // Non-binary data and an undecodable frame are dropped.
    socket.onmessage?.({ data: "not-binary" });
    socket.onmessage?.({ data: new Uint8Array([9]).buffer });
    // A server never sends doc-close; the frame switch's default arm drops it.
    inject({ path: "pages/index.json", type: "doc-close" });
    // A server never sends "open"; the control switch's default arm drops it.
    inject({ message: { path: "pages/index.json", type: "open" }, type: "control" });
    // Control frames for paths this client never opened are ignored.
    inject({ message: { epoch: 1, path: "pages/other.json", type: "opened" }, type: "control" });
    inject({
      message: { code: "too-large", message: "x", path: "pages/other.json", type: "error" },
      type: "control",
    });
    // An error without a path has no doc to fail.
    inject({ message: { code: "rate-limited", message: "x", type: "error" }, type: "control" });
    // Doc-sync at a stale epoch or for an unopened path is dropped.
    inject({ body: new Uint8Array([0]), epoch: 99, path: "pages/index.json", type: "doc-sync" });
    inject({ body: new Uint8Array([0]), epoch: 1, path: "pages/other.json", type: "doc-sync" });

    await settle();
    // The connection survives all of it with its sync intact.
    expect(connection.status()).toBe("connected");
    expect(sourceText(handle!.doc).toString()).toBe(`{"tagName":"div"}`);
  });

  test("a failing hydratePath rejects as hydrate-failed", async () => {
    const fx = fixture();
    const connection = createWsCollabConnection({
      hydratePath: () => Promise.reject(new Error("no such file")),
      openTimeoutMs: 1000,
      url: "ws://loopback",
      webSocketImpl: socketImplFor(
        fx.host,
        { color: "#fff", login: "octocat", permission: "write" },
        fx.sockets,
      ),
    });
    cleanups.push(() => connection.destroy());
    const error = await openError(connection, "pages/never.json");
    expect(error?.code).toBe("hydrate-failed");
  });

  test("room-level dirty broadcasts to every subscriber on a source change", async () => {
    const fx = fixture();
    const a = await fx.connect().openDoc("pages/index.json");
    const b = await fx.connect().openDoc("pages/index.json");
    await a!.whenSynced;
    await b!.whenSynced;
    const aDirty: boolean[] = [];
    const bDirty: boolean[] = [];
    a!.onDirty((d) => aDirty.push(d));
    b!.onDirty((d) => bDirty.push(d));
    // Fresh clean room: onDirty delivers the current (false) synchronously on subscribe.
    expect(aDirty).toEqual([false]);
    expect(bDirty).toEqual([false]);

    // Edit the SOURCE text (what the studio's mirror folds into) — structure edits don't dirty.
    a!.doc.transact(() => {
      const s = sourceText(a!.doc);
      s.insert(s.length, " ");
    }, LOCAL_ORIGIN);
    await settle();
    expect(aDirty.at(-1)).toBe(true);
    expect(bDirty.at(-1)).toBe(true);

    // A persist resets the baseline (markPersisted) and clears dirty for everyone.
    fx.host.markPersisted("pages/index.json");
    await settle();
    expect(aDirty.at(-1)).toBe(false);
    expect(bDirty.at(-1)).toBe(false);

    // Baseline moved: a further source edit re-dirties.
    a!.doc.transact(() => {
      const s = sourceText(a!.doc);
      s.insert(s.length, "!");
    }, LOCAL_ORIGIN);
    await settle();
    expect(aDirty.at(-1)).toBe(true);
    expect(bDirty.at(-1)).toBe(true);
  });

  test("a late joiner learns the room's current dirty state during the open handshake", async () => {
    const fx = fixture();
    const a = await fx.connect().openDoc("pages/index.json");
    await a!.whenSynced;
    a!.doc.transact(() => {
      const s = sourceText(a!.doc);
      s.insert(s.length, "edited");
    }, LOCAL_ORIGIN);
    await settle();

    const c = await fx.connect().openDoc("pages/index.json");
    await c!.whenSynced;
    const cDirty: boolean[] = [];
    c!.onDirty((d) => cDirty.push(d));
    await settle();
    // Whether the handshake doc-dirty landed before or after subscribe, the value converges to true.
    expect(cDirty.at(-1)).toBe(true);
  });

  test("onDirty delivers the current state synchronously and unsubscribes cleanly", async () => {
    const fx = fixture();
    const handle = await fx.connect().openDoc("pages/index.json");
    await handle!.whenSynced;
    const seen: boolean[] = [];
    const off = handle!.onDirty((d) => seen.push(d));
    // Fires synchronously with the current (clean) value the moment we subscribe.
    expect(seen).toEqual([false]);
    off();
    handle!.doc.transact(() => {
      const s = sourceText(handle!.doc);
      s.insert(s.length, "x");
    }, LOCAL_ORIGIN);
    await settle();
    // After unsubscribing, no further callbacks land.
    expect(seen).toEqual([false]);
  });

  test("a refused save reaches every subscriber's onConflict, until it unsubscribes", async () => {
    const fx = fixture();
    const connection = fx.connect();
    const a = await connection.openDoc("pages/index.json");
    const b = await fx.connect().openDoc("pages/index.json");
    await a!.whenSynced;
    await b!.whenSynced;
    const seenA: CollabConflict[] = [];
    const seenB: CollabConflict[] = [];
    const off = a!.onConflict!((conflict) => seenA.push(conflict));
    b!.onConflict!((conflict) => seenB.push(conflict));
    fx.host.conflict("pages/index.json", { diskHash: "sha256-x", docId: "d1" });
    await settle();
    expect(seenA).toEqual([{ diskHash: "sha256-x", docId: "d1" }]);
    expect(seenB).toEqual(seenA);
    off();
    fx.host.conflict("pages/index.json", { diskHash: null, docId: null });
    // One for a path this client never opened is dropped.
    fx.sockets[0]!.onmessage?.({
      data: encodeFrame({
        message: { diskHash: null, docId: null, path: "pages/other.json", type: "doc-conflict" },
        type: "control",
      }).buffer,
    });
    await settle();
    expect(seenA).toHaveLength(1);
    expect(seenB).toHaveLength(2);
  });

  test("markPersisted on an unknown path and a doc-dirty for an unopened path are no-ops", async () => {
    const fx = fixture();
    const connection = fx.connect();
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    // No room for this path — early return, no throw.
    fx.host.markPersisted("pages/never-opened.json");
    // A doc-dirty for a path this client never opened is dropped by handleControl.
    fx.sockets[0]!.onmessage?.({
      data: encodeFrame({
        message: { dirty: true, path: "pages/other.json", type: "doc-dirty" },
        type: "control",
      }).buffer,
    });
    await settle();
    expect(connection.status()).toBe("connected");
  });

  test("a dropped connection reconnects, re-opens, and resyncs offline edits", async () => {
    const fx = fixture();
    const connection = createWsCollabConnection({
      openTimeoutMs: 1000,
      reconnectDelayMs: 1,
      reconnectRandom: () => 1,
      url: "ws://loopback",
      webSocketImpl: socketImplFor(
        fx.host,
        { color: "#fff", login: "octocat", permission: "write" },
        fx.sockets,
      ),
    });
    cleanups.push(() => connection.destroy());
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    seedStructure(handle!.doc, { tagName: "before-drop" });
    await settle();

    const statuses: string[] = [];
    handle!.onStatus((s) => statuses.push(s));
    // Presence published before the drop: reconnect must re-publish the full local state.
    handle!.awareness.setLocalState({ user: { login: "octocat" } });
    await settle();
    // Server-side drop; client reconnects with a fresh socket.
    fx.sockets[0]!.dropFromServer();
    // Offline edit while disconnected.
    handle!.doc.transact(() => {
      structureMap(handle!.doc).set("tagName", "edited-offline");
    }, LOCAL_ORIGIN);
    await settle(30);

    expect(statuses).toContain("offline");
    expect(statuses).toContain("connected");
    // The local awareness state survived the reconnect re-publish.
    expect(handle!.awareness.getLocalState()).toEqual({ user: { login: "octocat" } });
    // A second client sees the offline edit after resync — and the re-published presence.
    const b = await fx.connect().openDoc("pages/index.json");
    await b!.whenSynced;
    await settle();
    expect(yDocToJson(b!.doc).tagName).toBe("edited-offline");
    const seenByB = [...b!.awareness.getStates().values()];
    expect(seenByB.some((s) => s["user"]?.login === "octocat")).toBe(true);
  });

  test("a socket error is a no-op — the close handler owns retry", async () => {
    const fx = fixture();
    const connection = fx.connect();
    await connection.openDoc("pages/index.json");
    expect(connection.status()).toBe("connected");
    fx.sockets[0]!.onerror?.();
    expect(connection.status()).toBe("connected");
  });

  test("a duplicate close event does not leak a reconnect attempt past destroy()", async () => {
    const fx = fixture();
    const connection = createWsCollabConnection({
      openTimeoutMs: 1000,
      reconnectDelayMs: 1,
      reconnectRandom: () => 1,
      url: "ws://loopback",
      webSocketImpl: socketImplFor(
        fx.host,
        { color: "#fff", login: "octocat", permission: "write" },
        fx.sockets,
      ),
    });
    cleanups.push(() => connection.destroy());
    await connection.openDoc("pages/index.json");
    const socketCount = fx.sockets.length;
    // A transport that fires close twice for one socket (not spec-conformant, but WsLike's
    // Contract does not forbid it) must not leak a reconnect past destroy(): the first close
    // Schedules a retry timer, and a second one must neither arm another nor lose track of it.
    fx.sockets[0]!.onclose?.();
    fx.sockets[0]!.onclose?.();
    connection.destroy();
    await settle(30);
    // An orphaned first timer would have fired connect() again, minting a new socket: the
    // Scheduler arms one retry at a time, and destroy() disposes it.
    expect(fx.sockets.length).toBe(socketCount);
  });
});

describe("epoch continuity", () => {
  /** A client that has synced `pages/index.json` and counts its resets, reconnecting after 1 ms. */
  async function joined(fx: Fixture) {
    const connection = fx.connect({}, 1);
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    const seen = { resets: 0 };
    handle!.onReset(() => {
      seen.resets += 1;
    });
    return { connection, handle: handle!, seen };
  }

  test("a client away across a resetDoc resets once and never merges its old history", async () => {
    const fx = fixture();
    const { connection, seen } = await joined(fx);
    // Both ends close; every event below lands before the 1 ms rejoin.
    fx.sockets[0]!.close();
    fx.files.set("pages/index.json", `{"tagName":"changed"}`);
    fx.host.resetDoc("pages/index.json");
    await settle(30);
    expect(seen.resets).toBe(1);
    expect(fx.host.sourceOf("pages/index.json")).toBe(`{"tagName":"changed"}`);
    expect(fx.host.subscriberCount("pages/index.json")).toBe(0);
    const fresh = await connection.openDoc("pages/index.json");
    await fresh!.whenSynced;
    expect(sourceText(fresh!.doc).toString()).toBe(`{"tagName":"changed"}`);
  });

  test("a client away across a teardown resets once, and the room holds the file once", async () => {
    const fx = fixture();
    const { seen } = await joined(fx);
    fx.sockets[0]!.close();
    fx.host.destroyRoomIfEmpty("pages/index.json");
    await settle(30);
    expect(seen.resets).toBe(1);
    expect(fx.host.sourceOf("pages/index.json")).toBe(`{"tagName":"div"}`);
  });

  test("a client away across a host restart resets once", async () => {
    // Two random epoch starts collide with probability about 2^-32: a false failure that rare is
    // Accepted rather than stubbing the seed (collab.md §3).
    const fx = fixture();
    const { seen } = await joined(fx);
    fx.sockets[0]!.close();
    fx.restart();
    await settle(30);
    expect(seen.resets).toBe(1);
    expect(fx.host.sourceOf("pages/index.json")).toBe(`{"tagName":"div"}`);
  });

  test("a client back in the room it left keeps its offline edits and does not reset", async () => {
    const fx = fixture();
    const { handle, seen } = await joined(fx);
    fx.sockets[0]!.close();
    handle.doc.transact(() => {
      structureMap(handle.doc).set("tagName", "edited-offline");
    }, LOCAL_ORIGIN);
    await settle(30);
    expect(seen.resets).toBe(0);
    const peer = await fx.connect().openDoc("pages/index.json");
    await peer!.whenSynced;
    await settle();
    expect(yDocToJson(peer!.doc).tagName).toBe("edited-offline");
  });
});

describe("shared-document version (collab.md §5)", () => {
  /** A raw host connection that opens `path` declaring `schemaVersion`, and what it was sent. */
  async function rawOpen(fx: Fixture, schemaVersion: number, path = "pages/index.json") {
    const received: unknown[] = [];
    const conn = fx.host.connect(
      { close: () => {}, send: (data) => received.push(data) },
      { color: "#fff", login: "raw", permission: "write" },
    );
    conn.handleMessage(
      encodeFrame({ message: { path, schemaVersion, type: "open" }, type: "control" }),
    );
    await settle();
    return conn;
  }

  test("a client is refused from a room another version created", async () => {
    const fx = fixture();
    await rawOpen(fx, 3);
    const error = await openError(fx.connect(), "pages/index.json");
    expect(error?.code).toBe("schema-version-mismatch");
    expect(error?.message).toContain("newer version of Studio");
    expect(error?.message).toContain("version 3, this editor 2");
  });

  test("a refusal answering a re-open resets the live handle", async () => {
    const fx = fixture();
    const connection = createWsCollabConnection({
      openTimeoutMs: 1000,
      reconnectDelayMs: 1,
      reconnectRandom: () => 1,
      url: "ws://loopback",
      webSocketImpl: socketImplFor(
        fx.host,
        { color: "#fff", login: "octocat", permission: "write" },
        fx.sockets,
      ),
    });
    cleanups.push(() => connection.destroy());
    const handle = await connection.openDoc("pages/index.json");
    await handle!.whenSynced;
    let resets = 0;
    handle!.onReset(() => {
      resets += 1;
    });
    fx.sockets[0]!.dropFromServer();
    // While the client is away its room is replaced by one a newer editor created.
    fx.host.resetDoc("pages/index.json");
    await rawOpen(fx, 3);
    await settle(30);
    expect(resets).toBe(1);
    const error = await openError(connection, "pages/index.json");
    expect(error?.code).toBe("schema-version-mismatch");
  });
});
