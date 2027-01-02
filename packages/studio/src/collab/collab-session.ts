/**
 * CollabSession — the bridge between a tab's transactional document and a shared Y.Doc obtained
 * from `platform.collab(docPath)`.
 *
 * Outbound: the transact observer publishes every local transaction's forward JxDocOps into the Y
 * structure tree (un-instrumented and bypass writes reconcile by diff — the Y.Doc doubles as the
 * before-image). Inbound: remote Y transactions convert back into JxDocOps and replay through
 * `applyExternalDocOps`, riding the surgical canvas patcher; unconvertible shapes hard-reconcile
 * the tab from the Y tree. Undo becomes a local-origin-scoped Y.UndoManager registered as the tab's
 * history delegate.
 *
 * Saving is EXPLICIT even while attached: syncing edits to peers (the Y.Doc) is automatic, but
 * folding the shared source to disk is not. Local edits mark `tab.doc.dirty` immediately for
 * instant Save-button feedback; the room-level, server-authoritative unsaved state then arrives via
 * `handle.onDirty` (any peer's edit dirties the room for everyone; a save clears it for everyone).
 * Cmd+S / Save runs a serialize→mirror→flush, and the provider broadcasts the room clean once the
 * write lands.
 *
 * All yjs code sits behind a dynamic import: the unsplit bundle inlines the bytes, but module
 * evaluation defers until a collab session actually attaches.
 */

import { effect, onScopeDispose, reactive, toRaw } from "../reactivity";
import { getPlatform } from "../platform";
import { jsonClone } from "../utils/studio-utils";
import { cloneSelection } from "../tabs/selection";
import {
  applyExternalDocOps,
  isBatched,
  setBatchEndNotifier,
  rebaseHistory,
  setHistoryDelegate,
  setTransactGate,
  setTransactObserver,
  transactDoc,
} from "../tabs/transact";
import { isProjectConfigPath } from "../tabs/tab";
import type { TransactOrigin } from "../tabs/transact";
import type { TransactionRecord } from "../tabs/patch-ops";
import type { Tab } from "../tabs/tab";
import type { JxDocOp } from "@jxsuite/schema/doc-ops";
import type { CollabHandle } from "@jxsuite/collab/provider";
import type { JxDocumentValue, JxMutableNode, JxPath } from "@jxsuite/schema/types";
import type * as CollabNS from "@jxsuite/collab";
import type { CollabAwarenessState } from "@jxsuite/collab/awareness-types";
import { errorMessage } from "@jxsuite/schema/parse";
import type { DocumentRecord } from "@jxsuite/collab/schema";
import type * as Y from "yjs";
import {
  collabState,
  isCollabPath,
  registerCollabPath,
  unregisterCollabPath,
} from "./collab-state";
import type { PeerPresence } from "./collab-state";
import { notify } from "../services/notify";
import { noteRoomConflict } from "../project-state/buffer";
import { isContentHash } from "@jxsuite/protocol/project-state";

type CollabModule = typeof CollabNS;

/** How long the initial sync may take before falling back to solo editing. */
const SYNC_TIMEOUT_MS = 8000;
/** Debounce for the elected reconciler's structure→source mirror. */
const MIRROR_DEBOUNCE_MS = 800;

/**
 * The longest the shared source text may lag behind local edits while typing continues.
 *
 * The debounce above is re-armed on EVERY transaction, so any commit cadence faster than it starves
 * the mirror completely — and the canvas now commits on a ~500ms typing pause. Without a ceiling,
 * sustained writing would leave the source Y.Text (what peers preview and what providers persist)
 * frozen for the whole session. This bounds the lag instead: the debounce still coalesces bursts,
 * but a mirror is forced once the text is this stale.
 */
const MIRROR_MAX_LAG_MS = 2500;

let collabModulePromise: Promise<CollabModule> | null = null;

function loadCollab(): Promise<CollabModule> {
  collabModulePromise ??= import("@jxsuite/collab");
  return collabModulePromise;
}

/** Tabs can open before any platform registers (headless tests); collab simply stays off. */
function maybePlatform(): ReturnType<typeof getPlatform> | null {
  try {
    return getPlatform();
  } catch {
    return null;
  }
}

/** Serializer injected at studio init (file-ops' serializeDocument); avoids an import cycle. */
let _serialize: ((tab: Tab) => Promise<string>) | null = null;

export function configureCollabSerializer(fn: ((tab: Tab) => Promise<string>) | null): void {
  _serialize = fn;
}

/** Parser injected at studio init (file-ops' parseSourceForPath) for the source reconciler. */
export type CollabParser = (
  tab: Tab,
  text: string,
) => Promise<{ document: JxMutableNode; frontmatter?: DocumentRecord }>;

let _parse: CollabParser | null = null;

export function configureCollabParser(fn: CollabParser | null): void {
  _parse = fn;
}

/**
 * Re-reads an open tab's file from disk, injected at studio init (`files.ts`' `reloadFileInTab`, a
 * direct import would cycle). A reset room reseeds from the file, so the tab does too before it
 * joins the fresh room: otherwise the first participant back would seed the room's structure from
 * the document it held before, which no longer matches the room's text.
 */
let _reload: ((path: string) => Promise<void>) | null = null;

export function configureCollabReloader(fn: ((path: string) => Promise<void>) | null): void {
  _reload = fn;
}

/**
 * Who is told when a tab's session starts or ends. A surface bound to the session's shared text
 * (the Code view's Monaco) binds to ONE session: after a reset that session's Y.Doc is gone, and a
 * binding left on it shows the text the reset discarded for as long as the surface stands.
 */
const sessionListeners = new Set<(tab: Tab) => void>();

/** Hear every session `tab`s start and end. Returns the call that stops it. */
export function onCollabSessionChange(listener: (tab: Tab) => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function announceSession(tab: Tab): void {
  for (const listener of sessionListeners) {
    listener(tab);
  }
}

/**
 * The tab's current session, as an identity a surface compares against the one it bound to, or
 * `null` when it has none.
 */
export function collabSessionOf(tab: Tab): object | null {
  return runtimeOf(tab)?.session ?? null;
}

/** Status-message sink injected at studio init (a direct statusbar import would cycle). */
let _notify: (message: string) => void = () => {};

export function configureCollabNotifier(fn: ((message: string) => void) | null): void {
  _notify = fn ?? (() => {});
}

interface ActiveSession {
  tab: Tab;
  path: string;
  handle: CollabHandle;
  collab: CollabModule;
  undoManager: InstanceType<CollabModule["UndoManager"]> | null;
  /** The last document root reference produced through transactDoc (bypass-write detection). */
  lastSeenRef: object | null;
  /** Buffered forward ops while an AI batch runs; null outside batches. */
  batchOps: JxDocOp[] | null;
  batchNeedsDiff: boolean;
  /** Guards the frontmatter watcher against echoing remote-applied fields. */
  applyingRemoteFrontmatter: boolean;
  synced: boolean;
  canWrite: boolean;
  mirrorTimer: ReturnType<typeof setTimeout> | null;
  /** When the shared source text was last brought up to date; bounds the debounce's max lag. */
  lastMirrorAt?: number;
  /** Debounce for the source reconciler's Y.Text → structure parse mirror. */
  sourceParseTimer: ReturnType<typeof setTimeout> | null;
  /**
   * Which source surface currently speaks for this client's canonical lock.
   *
   * The lock is a room-level fact with no owner, and `leave()` reaches it from exactly one place —
   * the cleanup {@link canvas/canvas-render.ts}'s `createSourceCollabBinding` returns. Toggling Code
   * view off and on inside one round trip runs two mounts that overlap: the second `enter()` has
   * already re-flipped the lock by the time the first mount's cleanup fires, and that cleanup
   * released a lock the live mount was holding — leaving a co-edited buffer bound to a Y.Text that
   * the room no longer treats as canonical, with the structure mirror free to serialize over it.
   *
   * A token, minted synchronously by each `enter()`, is the identity the release checks. Call
   * order, not resolution order: `enter()` awaits a serialization, so the last mount to be ASKED
   * must win regardless of which round trip returns first.
   */
  sourceLockOwner: object | null;
  /** How many refusals (`doc-conflict`) this session has heard: a save compares it across a flush. */
  refusals: number;
  disposers: (() => void)[];
}

interface TabRuntime {
  watcherInstalled: boolean;
  /** Bumped on every detach; in-flight attaches abandon when it moves. */
  generation: number;
  session: ActiveSession | null;
  attaching: { generation: number; done: Promise<null> } | null;
  /** The re-read and re-attach a reset started, until it settles. */
  rejoining: Promise<void> | null;
  /**
   * The user asked to leave this document's session.
   *
   * Reactive, because the watcher effect that owns attach/detach has to re-run when it changes —
   * which is also why leaving is a STATE rather than a teardown verb: the effect stays the single
   * owner of the session lifecycle, and `Collaborate: Stop sharing` sets a flag it reads.
   */
  optedOut: { value: boolean };
}

/**
 * What a session's undo manager hands its stack listeners. A stack item's `meta` is Yjs's scratch
 * map for whoever owns the manager, and the two listeners in createSession are its only users: the
 * one key they write is the selection snapshot.
 */
interface StackItemEvent {
  stackItem: { meta: Map<"selection", JxPath[]> };
}

const runtimes = new WeakMap<Tab, TabRuntime>();

/** The attempt holding each path on the wire, so no two attempts for one path overlap. */
const attemptsByPath = new Map<string, Promise<null>>();

/** The sentence of a failure, without a trailing full stop (callers close their own sentence). */
function reasonOf(message: string): string {
  return message.replace(/\.$/, "");
}

/** Callers hold either the raw tab or a reactive proxy of it; key runtimes by the raw object. */
function rawTab(tab: Tab): Tab {
  return toRaw(tab);
}

/**
 * The document's shared frontmatter map, at the value type its writers keep.
 *
 * `frontmatterMap` hands back an untyped `Y.Map`, but only three writers ever touch it: the first
 * client's `seedStructure` (a {@link DocumentRecord}) and the two mirrors in this module, which copy
 * entries of a {@link DocumentRecord}. A key a parser left cleared may hold `undefined`, as
 * DocumentRecord itself allows.
 */
function sharedFrontmatterOf(collab: CollabModule, doc: Y.Doc): Y.Map<JxDocumentValue | undefined> {
  // SAFETY: every write to this map is a DocumentRecord entry (see the doc comment above).
  return collab.frontmatterMap(doc) as Y.Map<JxDocumentValue | undefined>;
}

/**
 * Whether the session is still synced, read fresh.
 *
 * A detach flips `synced` while an awaited parse or serialization is in flight; the narrowing
 * TypeScript carries over from a check made before the `await` cannot see that.
 */
function stillSynced(session: ActiveSession): boolean {
  return session.synced;
}

function runtimeOf(tab: Tab): TabRuntime | undefined {
  return runtimes.get(rawTab(tab));
}

function runtimeFor(tab: Tab): TabRuntime {
  const key = rawTab(tab);
  let runtime = runtimes.get(key);
  if (!runtime) {
    runtime = {
      attaching: null,
      generation: 0,
      rejoining: null,
      optedOut: reactive({ value: false }),
      session: null,
      watcherInstalled: false,
    };
    runtimes.set(key, runtime);
  }
  return runtime;
}

// ─── Global transact hooks (installed once; no-ops for unattached tabs) ──────

let hooksInstalled = false;

function installGlobalHooks(): void {
  if (hooksInstalled) {
    return;
  }
  hooksInstalled = true;
  setTransactObserver(onTransact);
  setBatchEndNotifier(onBatchEnd);
  /* Soft-freeze structural editing while ANYONE holds source-canonical (remote origins pass — they
     ARE the reconciler's mirror of the frozen representation).
     **Including the client holding the lock, which used to be exempt** (`&& !session.inSourceMode`).
     The exemption assumed a carrier that does not exist: a structural edit made by the lock holder
     never reaches the shared `Y.Text`, because `scheduleMirror` returns early while canonical is
     `"source"`, and nothing notices, because the source observer fires on TEXT changes only. So the
     tree and the text diverged, held apart until `leave()` — which runs `sourceParseNow` before
     releasing the lock, parses the UNCHANGED text back into a tree, and reverts the author's edit
     under `MIRROR_ORIGIN`. It then arrives at every peer through `applyExternalDocOps` (origin
     `"remote"`, which passes this gate by design), so the layer they deleted in the Outline
     reappeared seconds later with no explanation — and they were the one client this toast was
     never shown to.
     Mirroring the other way while source is canonical is not the alternative: it is exactly the
     round trip `services/monaco-buffer.ts`'s clause 5 exists to refuse. Clause 5's own reasoning
     settles this one — if the CRDT owns that text and the tree is DERIVED from it, then nobody may
     edit the tree directly, and "nobody" includes whoever is holding the pen. */
  setTransactGate((tab) => {
    const session = runtimeOf(tab)?.session;
    if (session?.synced && collabState(tab).sourceCanonical) {
      _notify("Source editing in progress — structural edits are paused");
      return "source-canonical";
    }
    return null;
  });
}

/** Test hook: uninstall global observers and forget module state. */
export function resetCollabForTests(): void {
  hooksInstalled = false;
  setTransactObserver(null);
  setBatchEndNotifier(null);
  setTransactGate(null);
  _serialize = null;
  _parse = null;
  _reload = null;
  _notify = () => {};
  attemptsByPath.clear();
}

function onTransact(tab: Tab, record: TransactionRecord, origin: TransactOrigin): void {
  const session = runtimeOf(tab)?.session;
  if (!session || !session.synced) {
    return;
  }
  session.lastSeenRef = toRaw(tab.doc.document);
  if (origin === "remote") {
    // The reconciler keeps source text fresh regardless of WHO edited the structure. The tab's
    // Dirty state is driven by the server's room-level `doc-dirty` broadcast (see onDirty in
    // CreateSession), not forced here.
    scheduleMirror(session);
    return;
  }
  if (session.canWrite) {
    publishRecord(session, record);
    scheduleMirror(session);
  }
  // Local edits leave the tab dirty (transactDoc already set it) until an explicit save flushes and
  // The provider broadcasts the room clean.
}

function onBatchEnd(tab: Tab): void {
  const session = runtimeOf(tab)?.session;
  if (!session?.synced || session.batchOps === null) {
    return;
  }
  const ops = session.batchOps;
  const needsDiff = session.batchNeedsDiff;
  session.batchOps = null;
  session.batchNeedsDiff = false;
  if (!session.canWrite) {
    return;
  }
  // One Y transaction — one wire message, one undo step for the whole AI run.
  session.undoManager?.stopCapturing();
  if (needsDiff) {
    publishDiff(session);
  } else if (ops.length > 0) {
    try {
      session.collab.applyDocOpsToY(session.handle.doc, ops, session.collab.LOCAL_ORIGIN);
    } catch {
      publishDiff(session);
    }
  }
  session.undoManager?.stopCapturing();
}

function publishRecord(session: ActiveSession, record: TransactionRecord): void {
  const forward = record.docOps.map((pair) => pair.forward);
  /* Buffered only while THIS tab has a lane segment open, which means the transaction just
     observed was the lane owner's: anyone else's write closes the segment before it runs, and the
     close flushes the buffer, so the Y document receives the owner's ops before the other writer's
     and in local order. */
  if (isBatched(session.tab)) {
    session.batchOps ??= [];
    if (forward.length === 0) {
      session.batchNeedsDiff = true;
    } else {
      session.batchOps.push(...forward);
    }
    return;
  }
  if (forward.length === 0) {
    // Un-instrumented mutation: the Y tree is the last-synced before-image — diff against it.
    publishDiff(session);
    return;
  }
  try {
    session.collab.applyDocOpsToY(session.handle.doc, forward, session.collab.LOCAL_ORIGIN);
  } catch {
    publishDiff(session);
  }
}

/**
 * Make the Y structure tree match the tab's document (diff when possible, whole-document merge
 * beyond).
 */
function publishDiff(session: ActiveSession): void {
  const { collab, handle, tab } = session;
  const before = collab.yDocToJson(handle.doc);
  const after = jsonClone(toRaw(tab.doc.document));
  const ops = collab.diffDocs(before, after);
  if (ops === null) {
    collab.replaceYStructure(handle.doc, after, collab.LOCAL_ORIGIN);
  } else if (ops.length > 0) {
    try {
      collab.applyDocOpsToY(handle.doc, ops, collab.LOCAL_ORIGIN);
    } catch {
      collab.replaceYStructure(handle.doc, after, collab.LOCAL_ORIGIN);
    }
  }
}

/** Replace the tab document in place from the Y tree (remote origin, full-render fallback). */
function reconcileTabFromY(session: ActiveSession): void {
  const next = session.collab.yDocToJson(session.handle.doc);
  transactDoc(
    session.tab,
    (t) => {
      const target = t.doc.document;
      for (const key of Object.keys(target)) {
        if (!(key in next)) {
          delete target[key];
        }
      }
      Object.assign(target, next);
    },
    { origin: "remote", skipHistory: true },
  );
}

// ─── Source mirror (Phase A: canonical is always "structure") ────────────────

/**
 * The elected structure mirror: the lowest write-capable client among those holding this room keeps
 * its source Y.Text fresh (collab.md §3.2). Presence is one channel per project, so a client that
 * holds another document never stands in for this one.
 */
function isReconciler(session: ActiveSession): boolean {
  return (
    session.canWrite && session.collab.isStructureMirror(session.handle.awareness, session.path)
  );
}

function scheduleMirror(session: ActiveSession): void {
  if (!_serialize || !isReconciler(session)) {
    return;
  }
  // While source holds the canonical lock, mirroring runs the OTHER way (parse, not serialize).
  if (session.collab.canonicalOf(session.handle.doc) === "source") {
    return;
  }
  // Re-arming on every transaction means a faster commit cadence would push the mirror out
  // Forever. Once the shared text is MIRROR_MAX_LAG_MS stale, stop deferring and mirror now.
  const now = Date.now();
  session.lastMirrorAt ??= now;
  if (now - session.lastMirrorAt >= MIRROR_MAX_LAG_MS) {
    if (session.mirrorTimer) {
      clearTimeout(session.mirrorTimer);
      session.mirrorTimer = null;
    }
    session.lastMirrorAt = now;
    void mirrorNow(session);
    return;
  }
  if (session.mirrorTimer) {
    clearTimeout(session.mirrorTimer);
  }
  session.mirrorTimer = setTimeout(() => {
    session.mirrorTimer = null;
    session.lastMirrorAt = Date.now();
    void mirrorNow(session);
  }, MIRROR_DEBOUNCE_MS);
}

/**
 * Whether the room's shared `text` already says what the tab holds: it parses to the tab's document
 * and frontmatter. Such a text is left exactly as it is. The server seeds a room from the file's
 * bytes, and a serialization of the same document normalizes them (a Markdown directive's fence, a
 * blank line), so writing one over the other would make a room nobody edited dirty, and its save
 * would rewrite the file. `false` when the text is empty, will not parse, or no parser is
 * configured: then nothing about it can be kept.
 */
async function textHoldsTab(session: ActiveSession, text: string): Promise<boolean> {
  if (!_parse || text === "") {
    return false;
  }
  const { collab, tab } = session;
  try {
    const parsed = await _parse(tab, text);
    return (
      collab.deepEqual(parsed.document, jsonClone(toRaw(tab.doc.document))) &&
      (parsed.frontmatter === undefined ||
        collab.deepEqual(parsed.frontmatter, jsonClone(toRaw(tab.doc.content.frontmatter))))
    );
  } catch {
    return false;
  }
}

/**
 * Serialize the tab and fold the text into source Y.Text (what providers persist and commit). A
 * shared text that already says what the tab holds is kept as it is ({@link textHoldsTab}), and
 * while the text is canonical (the Code view holds it) it is never written from the structure: the
 * structure is parsed out of it, not the other way round.
 */
async function mirrorNow(session: ActiveSession): Promise<void> {
  if (!_serialize || !session.synced) {
    return;
  }
  const { collab, handle } = session;
  if (collab.canonicalOf(handle.doc) === "source") {
    return;
  }
  if (await textHoldsTab(session, collab.sourceText(handle.doc).toString())) {
    return;
  }
  try {
    /* A format file is written over the room's CURRENT text, not the text this client last read:
       the shared text is the file (collab.md §3.1), and a comment a peer typed into it since is
       part of what the serializer must keep. This client's own read can be minutes old, because
       only the source reconciler parses the shared text back. */
    const { tab } = session;
    if (tab.doc.sourceFormat !== null) {
      const shared = session.collab.sourceText(session.handle.doc).toString();
      if (shared !== "") {
        tab.doc.source = shared;
      }
    }
    const text = await _serialize(tab);
    session.collab.updateSourceText(session.handle.doc, text, session.collab.MIRROR_ORIGIN);
  } catch {
    // Serialization failures leave the previous mirror in place; the next edit retries.
  }
}

// ─── Save ─────────────────────────────────────────────────────────────────────

/** Parse the shared source text back into the structure tree (the source reconciler's duty). */
async function sourceParseNow(session: ActiveSession): Promise<void> {
  if (!_parse || !session.synced || !session.canWrite) {
    return;
  }
  const { collab, handle, tab } = session;
  const rev = collab.canonicalRevOf(handle.doc);
  const text = collab.sourceText(handle.doc).toString();
  let parsed: Awaited<ReturnType<CollabParser>>;
  try {
    parsed = await _parse(tab, text);
  } catch {
    // Unparseable source: keep the last good structure (the preview goes stale, not wrong).
    return;
  }
  if (!stillSynced(session) || collab.canonicalRevOf(handle.doc) !== rev) {
    // The lock flipped while parsing; this mirror was computed against a dead representation.
    return;
  }
  // Diff when possible; past its limit or on a replay failure the whole-document merge keeps every
  // Container whose type is unchanged (collab.md §3.1), so nothing a peer is editing is orphaned.
  const ops = collab.diffDocs(collab.yDocToJson(handle.doc), parsed.document);
  if (ops === null) {
    collab.replaceYStructure(handle.doc, parsed.document, collab.MIRROR_ORIGIN);
  } else if (ops.length > 0) {
    try {
      collab.applyDocOpsToY(handle.doc, ops, collab.MIRROR_ORIGIN);
    } catch {
      collab.replaceYStructure(handle.doc, parsed.document, collab.MIRROR_ORIGIN);
    }
  }
  const frontmatter = sharedFrontmatterOf(collab, handle.doc);
  const next = parsed.frontmatter ?? {};
  handle.doc.transact(() => {
    // Detached copy: keys are deleted while iterating.
    const sharedKeys = [...frontmatter.keys()];
    for (const key of sharedKeys) {
      if (!(key in next)) {
        frontmatter.delete(key);
      }
    }
    for (const [key, value] of Object.entries(next)) {
      if (!collab.deepEqual(frontmatter.get(key), value)) {
        frontmatter.set(key, value);
      }
    }
  }, collab.MIRROR_ORIGIN);
}

/**
 * The code view's co-editing surface for a tab, or null when the tab isn't in a synced session.
 * `enter()` flips the canonical lock to source (seeding the text from the flipper's serialization);
 * `leave()` reverts to structure-canonical when the last source editor departs. `text` is the real
 * Y.Text and `awareness` the connection's Awareness — exactly what `collab/monaco-binding.ts`'s
 * `bindMonacoToYText` consumes (it owns the awareness `selection` field while bound).
 */
export function collabSourceContext(tab: Tab): {
  text: unknown;
  awareness: CollabHandle["awareness"];
  localOrigin: unknown;
  readOnly: boolean;
  enter: () => Promise<void>;
  leave: () => void;
} | null {
  const session = runtimeOf(tab)?.session;
  if (!session?.synced) {
    return null;
  }
  const { collab, handle } = session;
  /* THIS CONTEXT'S CLAIM ON THE LOCK, and the reason a release needs one.
     One context object is handed to one mount, and `leave()` is called by that mount's cleanup —
     but the lock it releases is the SESSION's, shared by every mount this client makes. Toggling
     Code view off and on inside one round trip overlaps two of them, and the first one's cleanup
     handed back a lock the second one had just taken. The token is minted synchronously at
     `enter()` so the ordering is the order the surfaces were asked for, not the order two
     serializations happened to resolve in. */
  let claim: object | null = null;
  const holdsClaim = () => claim !== null && session.sourceLockOwner === claim;
  return {
    awareness: handle.awareness,
    enter: async () => {
      claim = {};
      session.sourceLockOwner = claim;
      const local = handle.awareness.getLocalState();
      if (local) {
        handle.awareness.setLocalState({ ...local, focusedPath: session.path, mode: "source" });
      }
      if (!session.canWrite) {
        return;
      }
      /* The shared text is kept when it already says what the tab holds: it is the file's own
         bytes (the server seeds a room from them) or a peer's typing, and a serialization of the
         same document would normalize it, making the room dirty with no edit and its save a
         reformat. It is seeded from the structure only when the structure has moved on from it. */
      const current = collab.sourceText(handle.doc).toString();
      let seed = current;
      if (!(await textHoldsTab(session, current)) && _serialize) {
        try {
          seed = await _serialize(tab);
        } catch {
          seed = current;
        }
      }
      // Asked again across the await: a later mount owns the surface now, and seeding the shared
      // Text from THIS mount's serialization would push a stale document at the room.
      if (!holdsClaim()) {
        return;
      }
      collab.acquireSourceCanonical(handle.doc, seed, collab.LOCAL_ORIGIN);
    },
    leave: () => {
      // Not this mount's lock to hand back, and not its awareness state to reset either — the live
      // Mount is in source mode and says so.
      if (!holdsClaim()) {
        claim = null;
        return;
      }
      claim = null;
      session.sourceLockOwner = null;
      const local = handle.awareness.getLocalState();
      if (local) {
        handle.awareness.setLocalState({ ...local, mode: "structure" });
      }
      /* A client with no write access never reached `acquireSourceCanonical` above, so it holds
         nothing to hand back — and `releaseSourceCanonical` is itself a write to shared state,
         which the relay drops from a read-only socket anyway. The guard is right; it was never the
         asymmetry. See below for the one that was. */
      if (!session.canWrite) {
        return;
      }
      /* AND A READ-ONLY VIEWER MUST NOT COUNT AS SOMEONE STILL HOLDING THE LOCK.
         `otherSourceEditors` answers "who else has Code view open", per awareness, which is a
         different question from the one asked here: who else could be the reason not to release.
         A read-only guest publishes `mode: "source"` when they open Code view and then returns at
         the guard above — they can neither acquire the lock nor hand it back. Counted, they made
         the LAST WRITE-CAPABLE editor's departure release nothing, and their own departure release
         nothing: `meta.canonical` stayed `"source"` for the whole room, forever, and with the
         lock-holder exemption gone from the transact gate that is every client frozen out of every
         structural edit, with only the keyed "structural edits are paused" toast to explain it.
         The same `canWrite !== false` filter the reconciler election above uses, for the same
         reason: a client that cannot write cannot be the one holding a write. */
      const others = collab
        .otherSourceEditors(handle.awareness, session.path, handle.awareness.clientID)
        .filter((clientId) => handle.awareness.getStates().get(clientId)?.["canWrite"] !== false);
      if (others.length === 0) {
        // Freshen the structure mirror once more, then hand the lock back.
        void sourceParseNow(session).then(() => {
          collab.releaseSourceCanonical(handle.doc, collab.LOCAL_ORIGIN);
        });
      }
    },
    localOrigin: collab.LOCAL_ORIGIN,
    readOnly: !session.canWrite,
    text: collab.sourceText(handle.doc),
  };
}

/**
 * Whether this client is in `tab`'s session **without write access**.
 *
 * The single spelling of "this tab cannot be saved by me". A read-only client edits its local
 * reactive document freely — nothing blocks structural editing, and `transactDoc` still marks the
 * tab dirty — but `onTransact` gates BOTH `publishRecord` and `scheduleMirror` behind `canWrite`,
 * so those edits exist in this browser and nowhere else: not in the Y-doc, not on the relay, not on
 * disk. Every question that turns on "is this work recoverable from somewhere?" has to ask this
 * one, which is why it is exported rather than re-derived per caller.
 */
export function collabReadOnly(tab: Tab): boolean {
  const state = collabState(tab);
  return state.active && state.readOnly;
}

/**
 * Cmd+S for a collab tab: refresh the source mirror and ask the provider to persist now. Returns
 * false when the tab has no active session (caller saves through the file path as usual), and false
 * when this client cannot write to the session it does have.
 *
 * **The read-only `false` is the load-bearing one.** This used to skip `mirrorNow` for a read-only
 * client and then flush and return `true` anyway — flushing a Y-doc that had received none of the
 * edits, and reporting the result as a save. `saveFile` stamped "Saved just now" on it and the tab
 * strip's Save button closed the tab on top of work that was still only in the browser. Answering
 * `false` is the truth; `saveFile` is where the read-only tab is refused outright, so this never
 * becomes a licence to write the file behind the room's back.
 */
export async function collabSave(tab: Tab): Promise<boolean> {
  return (await saveRoom(tab)) !== null;
}

/** The session a save or revert of `tab` goes through: synced, and this client may write to it. */
function writableSession(tab: Tab): ActiveSession | null {
  const session = runtimeOf(tab)?.session;
  return session?.synced && session.canWrite ? session : null;
}

/** Whether `tab` saves through a room: it has a synced session this client may write to. */
export function savesThroughRoom(tab: Tab): boolean {
  return writableSession(tab) !== null;
}

/** Bring the room's source text up to date with the structure now, as a save does first. */
async function mirrorForSave(session: ActiveSession): Promise<void> {
  if (session.mirrorTimer) {
    clearTimeout(session.mirrorTimer);
    session.mirrorTimer = null;
  }
  // While the Code view holds the lock the text is the document: it is flushed as it stands.
  if (session.collab.canonicalOf(session.handle.doc) === "structure") {
    await mirrorNow(session);
  }
}

/**
 * Save the room `tab` co-edits (`project-state.md` §6.1): `"saved"` once the room persisted,
 * `"refused"` when the host refused it because the file changed under it (the tab is conflicted
 * from here), and `null` when the tab has no session this client can save (as {@link collabSave}'s
 * `false`). `baseHash` names the bytes the save replaces in place of the room's own base: the
 * author chose to keep the room's edits over what is on disk now.
 */
export async function saveRoom(
  tab: Tab,
  options: { baseHash?: string | null } = {},
): Promise<"saved" | "refused" | null> {
  const session = writableSession(tab);
  if (!session) {
    return null;
  }
  await mirrorForSave(session);
  const { refusals } = session;
  try {
    await (options.baseHash === undefined
      ? session.handle.flush()
      : session.handle.flush({ baseHash: options.baseHash }));
  } catch (error) {
    /* A refusal reaches every participant before the requester's acknowledgement (collab.md §2.3):
       it is the one failed save with an answer of its own. */
    if (session.refusals !== refusals) {
      return "refused";
    }
    throw error;
  }
  if (session.refusals !== refusals) {
    return "refused";
  }
  // The room is on disk, so a conflict reported before this save no longer stands.
  noteRoomConflict(tab, false);
  return "saved";
}

/**
 * The bytes a save of the room `tab` co-edits would write, mirrored as a save mirrors them, or
 * `null` when the tab has no session this client can save.
 */
export async function roomSource(tab: Tab): Promise<string | null> {
  const session = writableSession(tab);
  if (!session) {
    return null;
  }
  await mirrorForSave(session);
  return session.collab.sourceText(session.handle.doc).toString();
}

/**
 * Take the disk's copy for the room `tab` co-edits (`project-state.md` §6.1): the room drops its
 * unsaved edits, every participant's session is reset, and this tab re-reads its file before it
 * joins the fresh room. Resolves `false`, discarding nothing, when the tab has no session this
 * client can write to or its provider cannot revert a room.
 */
export async function revertRoom(tab: Tab): Promise<boolean> {
  const session = writableSession(tab);
  if (!session?.handle.revert) {
    return false;
  }
  await session.handle.revert();
  await runtimeOf(tab)?.rejoining;
  return true;
}

/**
 * Refresh mirrors and flush every active session (call before commits). Every co-edited tab is
 * tried; it then throws one error naming each file that could not be saved (collab.md §1.2).
 */
export async function flushAllCollab(): Promise<void> {
  const failures: { path: string; reason: string }[] = [];
  for (const tab of liveTabs) {
    const session = runtimeOf(tab)?.session;
    if (!session?.synced) {
      continue;
    }
    try {
      await collabSave(tab);
    } catch (error) {
      failures.push({ path: session.path, reason: errorMessage(error) });
    }
  }
  if (failures.length > 0) {
    const paths = failures.map((failure) => failure.path).join(", ");
    throw new Error(`Could not save ${paths}: ${failures[0]!.reason}`);
  }
}

// ─── Attach / detach ─────────────────────────────────────────────────────────

/** Tabs with installed watchers (module-scoped so flushAllCollab can walk them). */
const liveTabs = new Set<Tab>();

/**
 * Idempotently wire collaboration for a tab. Installs a per-tab watcher that attaches a session for
 * the tab's file unless the author has opted out, and tears everything down when the tab's scope is
 * disposed.
 *
 * The watcher used to carry a second condition — detach while the tab is "drilled into" a
 * sub-document — guarding a `session.documentStack` that nothing could ever push onto. It never
 * fired, and a tab holds one document now: drilling in opens a tab of its own, which gets its own
 * watcher for its own file.
 *
 * **`project.json` is out of replication.** It is the one document whose edits arrive from surfaces
 * that are not the canvas — every settings form, the imports panel, the deploy flow — and whose
 * value the studio ITSELF reads to configure formats, extensions, schemas and the style cascade. A
 * shared Y.Doc over it would mean a peer's extension list reconfiguring your editor mid-keystroke,
 * and the source-canonical freeze would pause configuration edits that have nothing to do with
 * text. Returning here is the whole gate: no session is attached, so `setHistoryDelegate` is never
 * called for this tab and its history stays the local op log `tabs/project-config.ts` transacts
 * on.
 */
export function ensureCollab(tab: Tab): void {
  const platform = maybePlatform();
  if (!platform?.collab || !tab.documentPath || isProjectConfigPath(tab.documentPath)) {
    return;
  }
  // A file that did not parse is a stand-in here, which no room may be given.
  if (tab.doc.unread !== null) {
    return;
  }
  const runtime = runtimeFor(tab);
  if (runtime.watcherInstalled) {
    return;
  }
  runtime.watcherInstalled = true;
  installGlobalHooks();
  liveTabs.add(tab);
  tab.scope.run(() => {
    effect(() => {
      if (runtime.optedOut.value) {
        detachSession(tab);
      } else {
        void attachSession(tab);
      }
    });
    onScopeDispose(() => {
      liveTabs.delete(tab);
      detachSession(tab);
    });
  });
}

/**
 * Join or leave this document's collaboration session — the idempotent setter behind `Collaborate:
 * Share this document` and `Collaborate: Stop sharing` (collab.md §4).
 *
 * Leaving sets a flag the watcher effect reads rather than calling `detachSession` directly, so the
 * effect remains the one owner of the session lifecycle and re-joining is the same call with the
 * other value. Calling it twice with the same value does nothing, which is the property the
 * `app-commands` pairing test checks for.
 *
 * @param {Tab} tab - @param {boolean} enabled
 */
export function setCollabEnabled(tab: Tab, enabled: boolean): void {
  const runtime = runtimeFor(tab);
  if (runtime.optedOut.value === !enabled) {
    /* Share is also the retry (collab.md §4): a failed tab attaches again, nothing else does. */
    if (enabled && runtime.watcherInstalled && collabState(tab).status === "failed") {
      void attachSession(tab);
    }
    return;
  }
  runtime.optedOut.value = !enabled;
  if (!runtime.watcherInstalled && enabled) {
    ensureCollab(tab);
  }
}

/** True while the user has not opted this tab out of collaboration. */
export function isCollabEnabled(tab: Tab): boolean {
  return runtimeOf(tab)?.optedOut.value !== true;
}

/**
 * Take a tab out of its room before Studio rewrites its file on the way to another path. The server
 * answers such a write with a reset, and the reset's re-read of the OLD path would find the new
 * format's bytes there. {@link rekeyCollab} joins again.
 */
export function leaveCollab(tab: Tab): void {
  detachSession(tab);
}

/** Re-key after a file rename: tear down and re-attach against the new path. */
export function rekeyCollab(tab: Tab): void {
  const runtime = runtimeOf(tab);
  if (!runtime?.watcherInstalled) {
    ensureCollab(tab);
    return;
  }
  detachSession(tab);
  void attachSession(tab);
}

/**
 * Join the fresh room a reset left, once the tab holds the copy that belongs in it (collab.md §3).
 * A tab with `unsaved` edits that was away while the room's history moved keeps its own document
 * and mirrors it into the fresh room's source, so the room reports it unsaved as the tab did. Every
 * other tab re-reads the file the room reseeds from. A reset room starts from the file with no
 * structure, and the first participant back seeds its structure from the document it holds: one
 * that kept the old room's edits would seed them under the file's text, a room reporting itself
 * clean while every view showed edits it does not hold. A tab that left the session, or closed,
 * while the file was read stays out.
 */
async function rejoin(tab: Tab, path: string, unsaved: boolean): Promise<void> {
  if (!unsaved) {
    try {
      await _reload?.(path);
    } catch {
      // The reload reports its own failure; the room still reseeds from whatever is on disk.
    }
  }
  const runtime = runtimeFor(tab);
  if (liveTabs.has(tab) && !runtime.optedOut.value) {
    await attachSession(tab, unsaved);
  }
}

async function attachSession(tab: Tab, unsaved = false): Promise<void> {
  const runtime = runtimeFor(tab);
  if (runtime.session || runtime.attaching?.generation === runtime.generation) {
    return;
  }
  const { documentPath: path } = tab;
  /* The project file never joins (see {@link ensureCollab}), whichever way a tab reaches here: a
     rename onto its path re-keys a tab whose watcher is already installed, and a share toggle runs
     the watcher again. The gate in `ensureCollab` sees neither. */
  if (path && isProjectConfigPath(path)) {
    return;
  }
  const platform = maybePlatform();
  if (!path || !platform?.collab) {
    /* Not a failure and not a session: this build/platform has no collaboration to offer. Saying
       so is the difference between "nobody else is here" and "something broke" (collab.md §4). */
    collabState(tab).status = "unavailable";
    return;
  }
  const { generation } = runtime;
  const state = collabState(tab);
  state.status = "connecting";
  state.attachError = "";
  /* An attach asked for while a superseded one is still ending waits for it (collab.md §4): the
     earlier attempt destroys its handle when its generation moved, which frees the path. */
  const earlier: Promise<null>[] = [];
  for (const pending of [runtime.attaching?.done, attemptsByPath.get(path)]) {
    if (pending) {
      earlier.push(pending);
    }
  }
  let handle: CollabHandle | null = null;
  const gate = Promise.withResolvers<null>();
  const registration = { done: gate.promise, generation };
  void (async () => {
    try {
      await Promise.all(earlier);
      if (runtime.generation !== generation) {
        return;
      }
      const [collab, opened] = await Promise.all([loadCollab(), platform.collab!(path)]);
      handle = opened;
      if (!handle) {
        /* The platform answered that no room serves this document here: nothing went wrong, so
           nothing is said (collab.md §4). `detached` is only the author having left. */
        if (runtime.generation === generation) {
          state.status = "unavailable";
        }
        return;
      }
      if (runtime.generation !== generation) {
        handle.destroy();
        return;
      }
      // Assigned synchronously: a Promise executor runs before its constructor returns.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The shared document did not finish its first sync.")),
          SYNC_TIMEOUT_MS,
        );
      });
      try {
        await Promise.race([handle.whenSynced, timeout]);
      } finally {
        clearTimeout(timer);
      }
      if (runtime.generation !== generation) {
        handle.destroy();
        return;
      }
      /* Leave a room another shared-document version seeded before writing anything into it: the
         host refuses most such opens, but the separately shipped gateway may predate that check
         (collab.md §5). */
      const skew = collab.roomSchemaSkew(handle.doc);
      if (skew !== null) {
        throw new Error(skew);
      }
      runtime.session = createSession(tab, path, collab, handle, unsaved);
      state.active = true;
      state.status = "synced";
      state.readOnly = !runtime.session.canWrite;
      state.attachError = "";
      registerCollabPath(path);
      announceSession(tab);
    } catch (error) {
      /* An attach that was tried and could not complete is `failed`, never `detached`: a relay that
         is down and a document the author left must not look alike (collab.md §4). A failure the
         author walked away from is not theirs to hear about. */
      handle?.destroy();
      if (runtime.generation !== generation) {
        return;
      }
      state.status = "failed";
      state.active = false;
      state.attachError = reasonOf(error instanceof Error ? error.message : String(error));
      notify.warn(`Live collaboration is not available for "${path}" — ${state.attachError}.`, {
        key: `collab:${path}`,
        path,
        source: "Collaboration",
      });
    } finally {
      if (runtime.attaching === registration) {
        runtime.attaching = null;
      }
      if (attemptsByPath.get(path) === registration.done) {
        attemptsByPath.delete(path);
      }
      gate.resolve(null);
    }
  })();
  runtime.attaching = registration;
  attemptsByPath.set(path, registration.done);
  await registration.done;
}

/**
 * This client stops holding the room at `path`: it leaves its `rooms`, focus moves to the most
 * recently joined room still held, and a client that holds none withdraws its state, so a person
 * who has left every shared document leaves every roster (collab.md §2.4).
 */
function leaveRoom(awareness: CollabHandle["awareness"], path: string): void {
  /* SAFETY: every Studio client publishes its state through createSession's setLocalState call,
     which writes a CollabAwarenessState; `Partial` keeps each field optional for a state this
     client has not finished writing. */
  const local = awareness.getLocalState() as Partial<CollabAwarenessState> | null;
  if (local === null) {
    return;
  }
  const rooms = (local.rooms ?? []).filter((room) => room !== path);
  if (rooms.length === 0) {
    awareness.setLocalState(null);
    return;
  }
  if (local.focusedPath !== path) {
    awareness.setLocalState({ ...local, rooms });
    return;
  }
  awareness.setLocalState({
    ...local,
    focusedPath: rooms.at(-1) ?? null,
    mode: "structure",
    rooms,
    selection: null,
    structuralSelection: null,
  });
}

function detachSession(tab: Tab): void {
  const runtime = runtimeOf(tab);
  if (!runtime) {
    return;
  }
  runtime.generation += 1;
  const { session } = runtime;
  runtime.session = null;
  const state = collabState(tab);
  state.active = false;
  state.status = "detached";
  state.attachError = "";
  state.peers = [];
  // The room's refusal ends with the session: the tab holds a buffer of its own again.
  noteRoomConflict(tab, false);
  if (!session) {
    return;
  }
  unregisterCollabPath(session.path);
  if (!isCollabPath(session.path)) {
    leaveRoom(session.handle.awareness, session.path);
  }
  announceSession(tab);
  if (session.mirrorTimer) {
    clearTimeout(session.mirrorTimer);
  }
  if (session.sourceParseTimer) {
    clearTimeout(session.sourceParseTimer);
  }
  for (const dispose of session.disposers) {
    try {
      dispose();
    } catch {
      // Disposal is best-effort; the handle teardown below is what matters.
    }
  }
  setHistoryDelegate(tab, null);
  // Re-base the op-log history on the current document for solo editing.
  rebaseHistory(tab);
  session.undoManager?.destroy();
  session.handle.destroy();
}

function createSession(
  tab: Tab,
  path: string,
  collab: CollabModule,
  handle: CollabHandle,
  unsaved = false,
): ActiveSession {
  const identity = handle.identity();
  const session: ActiveSession = {
    applyingRemoteFrontmatter: false,
    batchNeedsDiff: false,
    batchOps: null,
    canWrite: identity ? identity.permission !== "read" : true,
    collab,
    disposers: [],
    handle,
    lastSeenRef: toRaw(tab.doc.document),
    mirrorTimer: null,
    path,
    sourceLockOwner: null,
    refusals: 0,
    sourceParseTimer: null,
    synced: false,
    tab,
    undoManager: null,
  };

  // Initial reconcile: first client seeds structure from the parsed doc; later clients adopt the
  // Shared tree when it differs from their local parse.
  const meta = collab.metaMap(handle.doc);
  let seededFromTab = false;
  if (meta.get("structureSeeded") === true) {
    const yJson = collab.yDocToJson(handle.doc);
    const tabJson = jsonClone(toRaw(tab.doc.document));
    if (!collab.deepEqual(yJson, tabJson)) {
      const ops = collab.diffDocs(tabJson, yJson);
      if (ops === null) {
        session.synced = true;
        reconcileTabFromY(session);
        session.synced = false;
      } else if (ops.length > 0) {
        applyExternalDocOps(tab, ops);
      }
    }
    session.applyingRemoteFrontmatter = true;
    const sharedFrontmatter = sharedFrontmatterOf(collab, handle.doc);
    for (const [key, value] of sharedFrontmatter.entries()) {
      tab.doc.content.frontmatter[key] = value;
    }
    session.applyingRemoteFrontmatter = false;
  } else if (session.canWrite) {
    seededFromTab = true;
    collab.seedStructure(handle.doc, jsonClone(toRaw(tab.doc.document)), {
      /* SAFETY: frontmatter is parsed YAML/JSON held as plain values, and jsonClone round-trips it
       * through JSON, so every value is JSON data, which JxDocumentValue includes. */
      frontmatter: jsonClone(toRaw(tab.doc.content.frontmatter)) as DocumentRecord,
      origin: collab.SEED_ORIGIN,
      sourceFormat: tab.doc.sourceFormat,
    });
  }
  session.lastSeenRef = toRaw(tab.doc.document);

  // The server owns the room-level unsaved state: `onDirty` fires synchronously with the current
  // Value on subscribe (delivered during the open handshake), so attaching to a clean room clears
  // Any dirty the initial reconcile set, and attaching to an already-dirty room shows dirty.
  session.disposers.push(
    handle.onDirty((dirty) => {
      tab.doc.dirty = dirty;
      // A save of the room landed, so a refusal before it no longer stands.
      if (!dirty) {
        noteRoomConflict(tab, false);
      }
    }),
  );
  /* The room's buffer state is the tab's (`project-state.md` §6.1): a refused save of the room
     makes the tab conflicted for every participant until the room saves. */
  const offConflict = handle.onConflict?.((conflict) => {
    session.refusals += 1;
    noteRoomConflict(tab, true, isContentHash(conflict.diskHash) ? conflict.diskHash : null);
  });
  if (offConflict) {
    session.disposers.push(offConflict);
  }

  /* Presence identity + write capability (drives reconciler election). The connection has one state
     for every document this client holds: it joins this one's `rooms`, and takes focus unless a
     Code view on another document holds it (collab.md §2.4). */
  /* SAFETY: this client's own state, written by this function and `leaveRoom` as a
     CollabAwarenessState; `Partial` keeps each field optional before the first write. */
  const previous = handle.awareness.getLocalState() as Partial<CollabAwarenessState> | null;
  const codeViewElsewhere = previous?.mode === "source" && previous.focusedPath !== path;
  const focus: Partial<CollabAwarenessState> = codeViewElsewhere
    ? { focusedPath: previous.focusedPath ?? null }
    : { focusedPath: path, mode: "structure", structuralSelection: null };
  handle.awareness.setLocalState({
    ...previous,
    canWrite: session.canWrite,
    rooms: [...new Set([...(previous?.rooms ?? []), path])],
    ...focus,
    user: identity
      ? {
          avatarUrl: identity.avatarUrl,
          color: identity.color,
          login: identity.login,
          name: identity.name,
        }
      : {
          color: collab.colorForKey(String(handle.awareness.clientID)),
          login: `guest-${handle.awareness.clientID % 1000}`,
        },
  });

  // Undo: local-origin-scoped Y.UndoManager replaces the op-log while attached.
  const undoManager = new collab.UndoManager(
    [collab.structureMap(handle.doc), collab.frontmatterMap(handle.doc)],
    { trackedOrigins: new Set([collab.LOCAL_ORIGIN]) },
  );
  session.undoManager = undoManager;
  const onStackAdd = ({ stackItem }: StackItemEvent) => {
    stackItem.meta.set("selection", cloneSelection(tab.session.selection));
  };
  const onStackPop = ({ stackItem }: StackItemEvent) => {
    const selection = stackItem.meta.get("selection");
    tab.session.selection = cloneSelection(selection ?? []);
  };
  undoManager.on("stack-item-added", onStackAdd);
  undoManager.on("stack-item-popped", onStackPop);
  session.disposers.push(() => {
    undoManager.off("stack-item-added", onStackAdd);
    undoManager.off("stack-item-popped", onStackPop);
  });
  setHistoryDelegate(tab, {
    canRedo: () => undoManager.canRedo(),
    canUndo: () => undoManager.canUndo(),
    redo: () => {
      undoManager.redo();
    },
    undo: () => {
      undoManager.undo();
    },
  });

  // Inbound: remote structure transactions → JxDocOps → the surgical pipeline.
  const structure = collab.structureMap(handle.doc);
  const structureObserver = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: { origin: unknown },
  ) => {
    if (transaction.origin === collab.LOCAL_ORIGIN || !session.synced) {
      return;
    }
    const ops = collab.yEventsToDocOps(events);
    if (ops === null) {
      reconcileTabFromY(session);
      return;
    }
    if (ops.length === 0) {
      return;
    }
    try {
      applyExternalDocOps(tab, ops);
    } catch {
      reconcileTabFromY(session);
    }
  };
  structure.observeDeep(structureObserver);
  session.disposers.push(() => structure.unobserveDeep(structureObserver));

  // The canonical-representation lock: while source holds it, structural surfaces soft-freeze
  // (Transact gate) and the source reconciler's parses arrive as MIRROR-origin structure changes.
  const tabState = collabState(tab);
  tabState.sourceCanonical = collab.canonicalOf(handle.doc) === "source";
  const lockMeta = collab.metaMap(handle.doc);
  const lockObserver = () => {
    tabState.sourceCanonical = collab.canonicalOf(handle.doc) === "source";
  };
  lockMeta.observe(lockObserver);
  session.disposers.push(() => lockMeta.unobserve(lockObserver));

  // The source reconciler (lowest write clientID in source mode) parses Y.Text back into the
  // Structure tree on a debounce, so every client's canvas previews source edits live.
  const source = collab.sourceText(handle.doc);
  const sourceObserver = (_event: Y.YTextEvent, transaction: { origin: unknown }) => {
    if (transaction.origin === collab.MIRROR_ORIGIN || !session.synced) {
      return;
    }
    if (collab.canonicalOf(handle.doc) !== "source") {
      return;
    }
    if (!collab.isSourceReconciler(handle.awareness, session.path)) {
      return;
    }
    if (session.sourceParseTimer) {
      clearTimeout(session.sourceParseTimer);
    }
    session.sourceParseTimer = setTimeout(() => {
      session.sourceParseTimer = null;
      void sourceParseNow(session);
    }, 600);
  };
  source.observe(sourceObserver);
  session.disposers.push(() => source.unobserve(sourceObserver));

  // Inbound frontmatter (per-field).
  const frontmatter = sharedFrontmatterOf(collab, handle.doc);
  const frontmatterObserver = (
    event: Y.YMapEvent<JxDocumentValue | undefined>,
    transaction: { origin: unknown },
  ) => {
    if (transaction.origin === collab.LOCAL_ORIGIN || !session.synced) {
      return;
    }
    session.applyingRemoteFrontmatter = true;
    try {
      for (const [key, change] of event.changes.keys) {
        if (change.action === "delete") {
          delete tab.doc.content.frontmatter[key];
        } else {
          tab.doc.content.frontmatter[key] = frontmatter.get(key);
        }
      }
    } finally {
      session.applyingRemoteFrontmatter = false;
    }
  };
  frontmatter.observe(frontmatterObserver);
  session.disposers.push(() => frontmatter.unobserve(frontmatterObserver));

  // Outbound frontmatter: frontmatter ops are not doc ops and never reach publishRecord, so watch the map deeply.
  tab.scope.run(() => {
    let lastJson = JSON.stringify(tab.doc.content.frontmatter);
    effect(() => {
      const json = JSON.stringify(tab.doc.content.frontmatter);
      if (json === lastJson) {
        return;
      }
      lastJson = json;
      if (session.applyingRemoteFrontmatter || !session.synced || !session.canWrite) {
        return;
      }
      // SAFETY: `json` is JSON.stringify of the frontmatter record above, so it parses to one.
      const local = JSON.parse(json) as DocumentRecord;
      handle.doc.transact(() => {
        // Detached copy: keys are deleted while iterating.
        const sharedKeys = [...frontmatter.keys()];
        for (const key of sharedKeys) {
          if (!(key in local)) {
            frontmatter.delete(key);
          }
        }
        for (const [key, value] of Object.entries(local)) {
          if (!collab.deepEqual(frontmatter.get(key), value)) {
            frontmatter.set(key, value);
          }
        }
      }, collab.LOCAL_ORIGIN);
      scheduleMirror(session);
    });

    // Publish the local structural selection for remote canvas overlays (peers filter by
    // FocusedPath, so per-doc boxes come free from the one project-level awareness state). The
    // Plain `selection` field belongs to the code view's Monaco binding (in-buffer text cursors)
    // — never write it here.
    effect(() => {
      // The whole selection SET crosses awareness, so a peer's canvas draws every node the author
      // Has selected. A selection of one publishes a one-entry list, which is the same box.
      // Empty stays `null` rather than `[]`: "this peer is not pointing at anything" is one fact
      // With one wire value, and every consumer already tests it by presence.
      const structuralSelection =
        tab.session.selection.length > 0 ? cloneSelection(tab.session.selection) : null;
      const local = handle.awareness.getLocalState();
      // Only the focused document's session publishes: the state names one document's selection.
      if (local && local["focusedPath"] === path) {
        handle.awareness.setLocalState({ ...local, structuralSelection });
      }
    });

    // Bypass-write net: any doc root swap that did not come through transactDoc (Monaco parse
    // Flush) reconciles by diff. Deferred one microtask so the transact observer marks its own
    // Refs first (the assignment happens mid-transaction, before the observer runs).
    effect(() => {
      const ref = toRaw(tab.doc.document);
      queueMicrotask(() => {
        const current = runtimeOf(tab)?.session;
        if (current !== session || !session.synced || !session.canWrite) {
          return;
        }
        const nowRef = toRaw(tab.doc.document);
        if (nowRef !== ref || nowRef === session.lastSeenRef) {
          return;
        }
        session.lastSeenRef = nowRef;
        publishDiff(session);
        scheduleMirror(session);
        // Dirty stays as the edit left it; the server's doc-dirty broadcast is authoritative.
      });
    });
  });

  // Presence roster + status.
  const state = collabState(tab);
  const awarenessObserver = () => {
    const peers: PeerPresence[] = [];
    for (const [clientId, peerState] of handle.awareness.getStates()) {
      if (clientId !== handle.awareness.clientID && peerState["user"]) {
        /* SAFETY: every Studio client publishes its state through the setLocalState call in
         * createSession above, which writes a CollabAwarenessState; a state with no `user` (a
         * client mid-handshake) was skipped by the check above. */
        peers.push({ clientId, state: peerState as CollabAwarenessState });
      }
    }
    state.peers = peers;
  };
  awarenessObserver();
  handle.awareness.on("change", awarenessObserver);
  session.disposers.push(
    () => handle.awareness.off("change", awarenessObserver),
    handle.onStatus((status) => {
      if (status === "offline" || status === "connecting") {
        state.status = "offline";
      } else if (session.synced) {
        state.status = "synced";
      }
    }),
    handle.onReset((cause) => {
      /* The server replaced this doc's history: drop the session and re-attach fresh. Which copy
         crosses is collab.md §3's: a tab that was away holding unsaved edits brings them; a reset
         the host announced while connected (a revert, a pull) takes the file's copy. */
      const keepOwn = cause === "away" && tab.doc.dirty;
      detachSession(tab);
      const runtime = runtimeFor(tab);
      const rejoining = rejoin(tab, path, keepOwn).finally(() => {
        if (runtime.rejoining === rejoining) {
          runtime.rejoining = null;
        }
      });
      runtime.rejoining = rejoining;
    }),
  );

  session.synced = true;
  /* Outside the structure-mirror election on purpose: the elected client re-attaching after this one
     adopts the seeded tree without an edit and never mirrors it, so the room would stay clean over
     unsaved edits until someone typed. A mirror the elected client runs serializes the same tree. */
  if (unsaved && seededFromTab) {
    void mirrorNow(session);
  }
  return session;
}
