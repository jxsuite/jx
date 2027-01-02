/// <reference lib="dom" />
import { toRaw } from "../reactivity";
import { jsonClone } from "../utils/studio-utils";
import { getNodeAtPath, pathsEqual } from "../state";
import {
  cloneSelection,
  primarySelection,
  pruneSelection,
  spliceCoordinate,
  structuralBatch,
} from "./selection";
import { applyDocOpToDoc, childArray, cloneValue, inverseOf } from "./doc-op-apply";
import { insertionSlot, planMove, shiftPrefixedIndex } from "@jxsuite/schema/doc-ops";
import {
  beginRecording,
  endRecording,
  getPatchConsumer,
  recordDocOp,
  recordFmOp,
  recordPatch,
} from "./patch-ops";

import type { JxDocOp, JxDocOpPair, TransactionRecord } from "./patch-ops";
import type { SelectionEffect } from "@jxsuite/ai/jx-tools";

import type { HistorySnapshot, Tab } from "../tabs/tab";
import type { JxPath } from "../state";

import type { JsonValue } from "../types";
import type {
  JxAttributeValue,
  JxDocumentValue,
  JxEventBinding,
  JxMutableNode,
  JxStateObject,
  JxStyle,
} from "@jxsuite/schema/types";
import {
  attributeStateKey,
  ensureNestedStyle,
  getNestedStyle,
  isEventBinding,
  isExpandedSignal,
  isNonNullObject,
  isRef,
  isTemplateString,
  observedAttributeFor,
} from "@jxsuite/schema/guards";
import { PAYLOAD_ATTRIBUTE, payloadOf, propSources, shorthandCarries } from "../utils/prop-source";
import type { PropSource } from "../utils/prop-source";

const HISTORY_LIMIT = 100;

/** Every Nth history entry stores a full snapshot so states can be materialized by replay. */
const CHECKPOINT_INTERVAL = 20;

/** Opt-out flag for patch-based history (forces full-snapshot-per-edit legacy behavior). */
function patchHistoryEnabled() {
  try {
    return typeof localStorage === "undefined" || !localStorage.getItem("jx-legacy-history");
  } catch {
    return true;
  }
}

/**
 * The node `path` names, for a mutation that cannot proceed without one. A path that no longer
 * resolves throws a TypeError inside the transaction, which rolls the transaction back, exactly as
 * dereferencing the missing node did before this check existed.
 */
function requireNodeAt(doc: JxMutableNode, path: JxPath): JxMutableNode {
  const node = getNodeAtPath(doc, path);
  if (!node) {
    throw new TypeError(`No node at path [${path.join(", ")}]`);
  }
  return node;
}

/** Forward/inverse pair for a single-key change on the node at path. */
function setKeyPair(
  path: JxPath,
  key: string,
  before: JxDocumentValue | undefined,
  after: JxDocumentValue | undefined,
): JxDocOpPair {
  return {
    forward: { key, op: "set-key", path, value: after },
    inverse: { key, op: "set-key", path, value: before },
  };
}

/** Any value that can sit at a document node key (undefined/null/"" deletes it). */
export type JxNodeValue =
  | JsonValue
  | JxMutableNode
  | (JxMutableNode | string)[]
  | JxEventBinding
  | undefined;

// ─── Transactional layer ─────────────────────────────────────────────────────

/**
 * Where a transaction came from: a direct user/tool edit, the undo/redo machinery replaying
 * recorded ops, or a remote collaborator's ops applied locally. Observers use this to avoid
 * republishing what they themselves applied.
 */
export type TransactOrigin = "user" | "history" | "remote";

/**
 * Module-level hook invoked at the end of every transactDoc (after the canvas patch apply and the
 * dirty mark). Registered by the collab layer to mirror local edits into a shared document; at most
 * one observer exists. `record.docOps` may be empty for un-instrumented mutations — observers must
 * handle that (e.g. by diffing).
 */
export type TransactObserver = (
  tab: Tab,
  record: TransactionRecord,
  origin: TransactOrigin,
) => void;

let _transactObserver: TransactObserver | null = null;

export function setTransactObserver(fn: TransactObserver | null) {
  _transactObserver = fn;
}

/**
 * Module-level gate consulted at transactDoc entry: return a refusal reason to block the mutation
 * (the collab layer soft-freezes structural editing while a peer holds source-canonical), or null
 * to proceed. Remote-origin transactions always pass — they ARE the frozen representation's
 * mirror.
 */
export type TransactGate = (tab: Tab, origin: TransactOrigin) => string | null;

let _transactGate: TransactGate | null = null;

export function setTransactGate(fn: TransactGate | null) {
  _transactGate = fn;
}

/**
 * Undo a transaction that threw part-way through, using the pairs it managed to record.
 *
 * **Why the inverses are enough.** Every mutator records its op AFTER its splice or assignment
 * succeeds, so `record.docOps` describes exactly the changes that landed — no more, no less.
 * Replaying their inverses in reverse is the same replay `undo` performs on a committed entry, run
 * against a document that never got a history entry. A mutator that changed the document WITHOUT
 * recording is already broken for undo; this is no weaker a guarantee than the one history gives.
 *
 * The document root reference is replaced so every effect re-reads, and nothing is marked consumed
 * — the canvas takes the full-render path, because the patch ops recorded for the half-applied
 * state describe changes that no longer exist.
 */
function rollbackFailedTransaction(
  tab: Tab,
  record: TransactionRecord,
  selectionBefore: JxPath[],
  dirtyBefore: boolean,
) {
  for (let i = record.docOps.length - 1; i >= 0; i--) {
    applyDocOpToDoc(tab.doc.document, toRaw(record.docOps[i]!.inverse));
  }
  for (let i = record.fmOps.length - 1; i >= 0; i--) {
    const op = record.fmOps[i]!;
    applyFmState(tab, op.field, op.before);
  }
  tab.doc.document = { ...toRaw(tab.doc.document) };
  // Mutators repair the selection as they go (`pruneSelection`, "select the clone"); rolling their
  // Edits back and leaving the selection pointing at coordinates that no longer exist would be its
  // Own corruption.
  tab.session.selection = selectionBefore;
  // `mutateUpdateFrontmatter` marks the tab dirty itself, mid-mutation. Rolling its write back and
  // Leaving the mark standing would report unsaved changes that no longer exist; restoring the
  // Captured value is right in both directions, since nothing but this transaction could have
  // Moved it.
  tab.doc.dirty = dirtyBefore;
}

/**
 * Whether a recorded transaction changed anything history could show. A record that holds no op at
 * all is an unrecorded write, which may have changed anything, so it keeps its checkpoint entry
 * (studio-ui-guidelines.md §9.2). Otherwise it is a change unless every document pair is a
 * `set-key` whose forward and inverse values serialize alike and every frontmatter op wrote back
 * what it found. `JSON.stringify` and not a deep equality: a write that only reorders an object's
 * keys is a change, because replay reproduces the order and the save writes it.
 */
function recordChanged(record: TransactionRecord): boolean {
  if (record.docOps.length === 0 && record.fmOps.length === 0) {
    return true;
  }
  if (!record.invertible) {
    return true;
  }
  for (const pair of record.docOps) {
    if (
      pair.forward.op !== "set-key" ||
      pair.inverse.op !== "set-key" ||
      JSON.stringify(pair.forward.value) !== JSON.stringify(pair.inverse.value)
    ) {
      return true;
    }
  }
  return record.fmOps.some((op) => JSON.stringify(op.before) !== JSON.stringify(op.after));
}

/**
 * Apply a document mutation transactionally: push to history and mark dirty. The mutationFn
 * receives the tab and should mutate tab.doc.document in place. A tab's document is written only
 * inside a transaction (studio-ui-guidelines.md §9.1); the one exception is a reload, which
 * {@link reloadDocument} states. A transaction whose ops wrote back what they found pushes no entry
 * (studio-ui-guidelines.md §9.2), though it still marks the tab dirty.
 *
 * **All of it or none of it.** A mutationFn that throws part-way — a batch whose third splice hits
 * a coordinate that is not one — used to leave the earlier splices standing in the live reactive
 * tree while the throw skipped the new document reference, the history entry, the dirty mark and
 * the collab observer: the document was changed on screen, unreachable by undo, and invisible to
 * Save. The exception now rolls the applied ops back ({@link rollbackFailedTransaction}) and only
 * then rethrows, so a failed transaction is indistinguishable from one that never ran.
 *
 * **AND IT SAYS WHETHER IT WROTE**, because {@link setTransactGate} made "returned normally" and
 * "changed the document" two different facts and nothing downstream could tell them apart. Under
 * the source-canonical freeze the dock's body commit is refused here — and its caller went on to
 * mark the buffer settled, so `tabBufferUnsaved`, `shouldWarnOnClose` and `hasUnsavedTabs` all
 * reported "nothing to lose" about text that only existed in the buffer. Every close then took it
 * with no prompt. A refusal is not an exception (it is an ordinary, expected state of the room), so
 * it is a return value: `false` means the document is exactly as it was.
 *
 * **AND IT SAYS WHO WROTE.** `actor` (else the scope {@link runAsActor} opened, else the person at
 * the keyboard) decides where the step lands: an actor that owns an open {@link BatchLane} folds it
 * into that lane's segment on this tab, and anyone else first closes whatever segment is open here,
 * so their edit is never folded into someone else's step (specs/ai.md §3.3).
 *
 * @param {Tab | null} tab
 * @param {(tab: Tab) => void} mutationFn
 * @param {TransactOptions} [opts]
 * @returns {boolean} True when the mutation was applied; false when there was no tab, or the gate
 *   refused it.
 */
export function transactDoc(
  tab: Tab | null,
  mutationFn: (tab: Tab) => void,
  { skipHistory = false, origin = "user", coalesceKey = null, actor = null }: TransactOptions = {},
): boolean {
  if (!tab) {
    return false;
  }
  if (origin !== "remote" && _transactGate?.(tab, origin)) {
    return false;
  }
  // A file that did not parse holds a stand-in, which nothing may edit: its text is the document.
  if (tab.doc.unread !== null) {
    return false;
  }
  const writer = actor ?? _scopeActor;
  /* A remote collaborator's ops are the room's, not a local writer's: they skip history and are
     never published back, so they neither join a lane nor close one. */
  if (origin !== "remote") {
    closeForeignSegment(tab, writer);
  }
  const selectionBefore = cloneSelection(tab.session.selection);
  const dirtyBefore = tab.doc.dirty;
  beginRecording();
  let record: TransactionRecord;
  let failure: { error: unknown } | null = null;
  try {
    mutationFn(tab);
  } catch (error) {
    // Boxed rather than tested for truthiness: a mutation is free to throw a falsy value, and
    // "did it throw" must not become "was what it threw interesting".
    failure = { error };
  } finally {
    record = endRecording();
  }
  if (failure) {
    rollbackFailedTransaction(tab, record, selectionBefore, dirtyBefore);
    throw failure.error;
  }

  // Replace the document root reference so effects tracking tab.doc.document re-trigger.
  // Nested objects are shared — the mutation already modified them in place.
  const raw = toRaw(tab.doc.document);
  const newRef = { ...raw };

  // When the canvas patcher can apply this change surgically, mark the new root reference as
  // Consumed BEFORE assigning it — the canvas doc-effect runs synchronously on assignment and
  // Skips the full render for consumed references. Panels' own effects still fire as before.
  // Anything unrecorded or unclassifiable falls through to today's full-render path.
  const consumer = getPatchConsumer();
  /* A change to frontmatter fields alone records no document ops, but an entry drawn inside its
     collection's page shows its fields through live state the frame can take in place (studio.md
     §22.5), so it is asked of the consumer rather than taken as unrecorded. */
  const fieldsOnly = record.ops.length === 0 && record.fmOps.length > 0;
  const verdict =
    consumer === null
      ? { patchable: false, reason: "no-patch-consumer" }
      : fieldsOnly && consumer.classifyFields && consumer.applyFields
        ? consumer.classifyFields(tab, record.fmOps)
        : record.ops.length === 0
          ? { patchable: false, reason: "unrecorded-mutation" }
          : consumer.classify(tab, record.ops);
  if (verdict.patchable) {
    consumer!.markConsumed(newRef, tab);
  }

  tab.doc.document = newRef;

  if (verdict.patchable) {
    try {
      if (fieldsOnly) {
        consumer!.applyFields?.(tab);
      } else {
        consumer!.apply(tab, record.ops, record);
      }
    } catch (error) {
      consumer!.escalate(
        `patch-apply-failed: ${error instanceof Error ? error.message : String(error)}`,
        tab,
      );
    }
  }

  if (!skipHistory && recordChanged(record)) {
    const lane = writer ? laneOwnedBy(writer) : null;
    if (lane) {
      joinSegment(lane, tab, record, selectionBefore);
    } else {
      pushHistoryEntry(tab, raw, record, selectionBefore, coalesceKey);
    }
  }

  tab.doc.dirty = true;

  _transactObserver?.(tab, record, origin);
  return true;
}

/**
 * Append a history entry for a completed transaction. With patch-based history, entries carry
 * replayable forward/inverse ops and only periodic checkpoints store full document snapshots —
 * eliminating the whole-document clone per edit. Non-invertible or un-instrumented transactions
 * store a snapshot, which always keeps every state recoverable.
 *
 * @param {Tab} tab
 * @param {JxMutableNode} raw - Post-mutation raw document
 * @param {TransactionRecord} record
 * @param {JxPath[]} selectionBefore
 */
function pushHistoryEntry(
  tab: Tab,
  raw: JxMutableNode,
  record: TransactionRecord,
  selectionBefore: JxPath[],
  coalesceKey: string | null = null,
) {
  const truncated = tab.history.snapshots.slice(0, tab.history.index + 1);
  const useOps =
    patchHistoryEnabled() &&
    record.invertible &&
    (record.docOps.length > 0 || record.fmOps.length > 0);

  // Successive commits to the same block are ONE undoable edit. Fold this transaction into the
  // Previous entry: its inverse already restores the state before the run began (undoing A→B then
  // B→C is C→A), so only the forward ops and the resulting document advance.
  const prev = truncated.at(-1);
  if (coalesceKey && useOps && prev && prev.coalesceKey === coalesceKey && prev.inverseOps) {
    prev.forwardOps = [...(prev.forwardOps ?? []), ...record.docOps.map((pair) => pair.forward)];
    // BOTH halves accumulate. Keeping only the run's first inverse would cover only the keys that
    // First commit happened to touch, so a later commit that changes the block's SHAPE — a plain
    // Block becoming rich, which clears `textContent` and writes `children` — would never be undone,
    // Leaving the node holding both keys at once. Undo replays inverses in reverse order, so
    // Appending yields "undo the last commit, then the one before it, …".
    prev.inverseOps = [...prev.inverseOps, ...record.docOps.map((pair) => pair.inverse)];
    prev.selection = cloneSelection(tab.session.selection);
    if (prev.document) {
      prev.document = jsonClone(raw);
    }
    tab.history.snapshots = truncated;
    tab.history.index = truncated.length - 1;
    return;
  }

  const needCheckpoint = !useOps || truncated.length % CHECKPOINT_INTERVAL === 0;
  truncated.push({
    document: needCheckpoint ? jsonClone(raw) : null,
    fmOps: useOps && record.fmOps.length > 0 ? record.fmOps : null,
    forwardOps: useOps ? record.docOps.map((p) => p.forward) : null,
    inverseOps: useOps ? record.docOps.map((p) => p.inverse) : null,
    coalesceKey,
    selection: cloneSelection(tab.session.selection),
    selectionBefore,
  });
  if (truncated.length > HISTORY_LIMIT) {
    // The new base entry must be a self-contained checkpoint before the old base is dropped.
    if (!truncated[1]!.document) {
      truncated[1]!.document = materializeState(truncated, 1);
    }
    truncated.shift();
  }
  tab.history.snapshots = truncated;
  tab.history.index = truncated.length - 1;
}

/**
 * Reconstruct the document at history state `target`: copy the nearest checkpoint at or before it,
 * then replay forward ops. Every entry holds either a snapshot or forward ops, so this always
 * succeeds.
 *
 * @param {HistorySnapshot[]} snapshots
 * @param {number} target
 * @returns {JxMutableNode}
 */
function materializeState(
  snapshots: { document: JxMutableNode | null; forwardOps?: JxDocOp[] | null }[],
  target: number,
): JxMutableNode {
  let base = target;
  while (base >= 0 && !snapshots[base]!.document) {
    base -= 1;
  }
  const checkpoint = base < 0 ? null : snapshots[base]!.document;
  if (!checkpoint) {
    throw new Error("history-missing-checkpoint");
  }
  const doc = jsonClone(checkpoint);
  for (let i = base + 1; i <= target; i++) {
    for (const op of snapshots[i]!.forwardOps ?? []) {
      applyDocOpToDoc(doc, op);
    }
  }
  return doc;
}

/**
 * Convenience: transact with a mutation fn that receives the document directly.
 *
 * @param {Tab | null} tab
 * @param {(doc: JxMutableNode) => void} fn
 * @param {{ skipHistory?: boolean; origin?: TransactOrigin }} [opts]
 * @returns {boolean} Whatever {@link transactDoc} answered — whether the mutation was applied.
 */
export function transact(
  tab: Tab | null,
  fn: (doc: JxMutableNode) => void,
  opts?: TransactOptions,
): boolean {
  return transactDoc(tab, (t) => fn(t.doc.document), opts);
}

/**
 * Apply externally-produced doc ops (a remote collaborator's edits) through the normal transaction
 * pipeline: the canvas patches surgically exactly as it does for undo/redo replay, panels' effects
 * fire, and — because the origin is "remote" — the transact observer will not republish them.
 * History is skipped; while a collab session is attached, undo is delegated (see
 * setHistoryDelegate) and local-only.
 *
 * @param {Tab} tab
 * @param {JxDocOp[]} ops
 */
export function applyExternalDocOps(tab: Tab, ops: JxDocOp[]) {
  transactDoc(
    tab,
    (t) => {
      for (const op of ops) {
        applyDocOp(t, op);
      }
    },
    { origin: "remote", skipHistory: true },
  );
}

/** What {@link applyDocOpsAsUser} did: wrote, had nothing to write, or was refused by the gate. */
export type ApplyDocOpsResult = "applied" | "unchanged" | "refused";

/**
 * Apply ops a tool PRODUCED (rather than a mutator performing the edit itself) as one ordinary
 * transaction: history, lanes, the gate, the canvas patch and the collab observer all see it as
 * they see any edit. Each op's inverse is computed against the raw document just before that op
 * lands, so a later op may address what an earlier one created, and the selection rule the producer
 * named is applied inside the same transaction, so a rollback restores it too.
 *
 * Empty ops are no transaction at all: no new root, no history entry, nothing published
 * (specs/ai.md §3.9). An op that cannot apply throws from `inverseOf` before it lands, and
 * `transactDoc` rolls back the ones before it and rethrows.
 *
 * @param {Tab} tab
 * @param {readonly JxDocOp[]} ops
 * @param {{ actor?: ActorRef | null; selection?: SelectionEffect }} [options]
 * @returns {ApplyDocOpsResult}
 */
export function applyDocOpsAsUser(
  tab: Tab,
  ops: readonly JxDocOp[],
  {
    actor = null,
    selection = { kind: "keep" },
  }: { actor?: ActorRef | null; selection?: SelectionEffect } = {},
): ApplyDocOpsResult {
  if (ops.length === 0) {
    return "unchanged";
  }
  const applied = transactDoc(
    tab,
    (t) => {
      for (const op of ops) {
        applyDocOp(t, op, inverseOf(toRaw(t.doc.document), op));
      }
      applySelectionEffect(t, selection);
    },
    { actor },
  );
  return applied ? "applied" : "refused";
}

/** Carry the tab's selection across an edit, as the producer's {@link SelectionEffect} says. */
function applySelectionEffect(tab: Tab, effect: SelectionEffect) {
  if (effect.kind === "prune") {
    for (const under of effect.under) {
      tab.session.selection = pruneSelection(tab.session.selection, under);
    }
  } else if (
    effect.kind === "follow" &&
    pathsEqual(primarySelection(tab.session.selection), effect.from)
  ) {
    tab.session.selection = [[...effect.to]];
  }
}

// ─── Document-op application ─────────────────────────────────────────────────

/** Document-level keys whose changes require a full scope/panel rebuild on the canvas. */
const DOC_META_KEYS = new Set([
  "state",
  "$media",
  "$head",
  "$elements",
  "imports",
  "$layout",
  "observedAttributes",
]);

/**
 * Apply a doc op to the live document AND record the matching canvas patch op, so undo/redo
 * transactions patch the canvas surgically like any other edit.
 *
 * @param {Tab} tab
 * @param {JxDocOp} op
 * @param {JxDocOp} inverse - The op that undoes this one: replay passes none (see below), a new
 *   edit its real inverse
 */
function applyDocOp(tab: Tab, op: JxDocOp, inverse: JxDocOp = op) {
  let prev: JxDocumentValue | undefined | null = null;
  if (op.op === "set-key") {
    const node = getNodeAtPath(tab.doc.document, op.path);
    prev = node?.[op.key];
  }
  applyDocOpToDoc(tab.doc.document, op);
  // The canvas lives in an iframe and can only be patched from VALUE-CARRYING ops (`record.docOps`),
  // Which is what crosses the bridge. Recording only the classification patch below left docOps
  // Empty on this path, so undo/redo posted an EMPTY patch: the document changed, the patch
  // Classified as applicable (suppressing the full render), and the canvas silently kept showing
  // The pre-undo content. Replaying an op IS a forward op — record it as one.
  //
  // On replay history never reads the inverse: undo/redo run with `skipHistory`, and the entry they
  // Replay already holds the pair. `markNonInvertible` would be wrong (it forces a whole-document
  // Checkpoint), so a replayed op is paired with itself.
  recordDocOp({ forward: op, inverse });
  switch (op.op) {
    case "set-key": {
      if (DOC_META_KEYS.has(op.key)) {
        recordPatch({ key: op.key, op: "doc-meta" });
      } else if (op.key === "style") {
        recordPatch({ op: "set-style", path: op.path });
      } else if (op.key === "textContent") {
        recordPatch({ op: "set-text", path: op.path });
      } else if (op.key === "attributes" || op.key === "cases" || op.key === "$props") {
        recordPatch({ op: "replace", path: op.path });
      } else {
        const isEvent =
          op.key.startsWith("on") && (isEventBinding(op.value) || isEventBinding(prev));
        recordPatch({ isEvent, key: op.key, op: "set-prop", path: op.path });
      }
      return;
    }
    case "insert-child": {
      recordPatch({ index: op.index, op: "insert", parentPath: op.parentPath });
      return;
    }
    case "remove-child": {
      recordPatch({ op: "remove", path: [...op.parentPath, "children", op.index] });
      return;
    }
    case "set-child": {
      recordPatch({ op: "replace", path: [...op.parentPath, "children", op.index] });
      return;
    }
    case "move-child": {
      recordPatch({
        fromPath: [...op.fromParentPath, "children", op.fromIndex],
        op: "move",
        toIndex: op.toIndex,
        toParentPath: op.toParentPath,
      });
      break;
    }
    default: {
      break;
    }
  }
}

// ─── Batch lanes (one actor's run of writes, one undo step per document) ─────

/**
 * An actor that is not the person at the keyboard writing to a document. The assistant's
 * `@jxsuite/ai` `Actor` is one: its `id` is `assistant:<sessionId|local>:<turnId>`.
 */
export interface ActorRef {
  readonly kind: "user" | "assistant" | "remote";
  readonly id: string;
  readonly turnId?: string;
}

/** The options {@link transactDoc} takes. */
export interface TransactOptions {
  skipHistory?: boolean;
  origin?: TransactOrigin;
  coalesceKey?: string | null;
  /** Who is writing; `null` (the default) is the person at the keyboard, or the open scope's. */
  actor?: ActorRef | null;
}

/**
 * One actor's run of writes that undoes as ONE step.
 *
 * A lane is open for a whole assistant turn. Each document it writes gets a **segment**, opened on
 * the lane's first write there and closed when the lane flushes, or earlier when anyone else writes
 * that document: the segment becomes one history entry and the other writer's edit becomes its own
 * after it, so a person's edit is never folded into the assistant's step and the steps keep the
 * order they happened in. A document the lane never wrote gets no entry at all.
 */
export interface BatchLane {
  readonly owner: ActorRef;
  /** Close every open segment now, one entry per document that recorded something. */
  readonly flush: () => void;
  /** Flush and retire the lane; returns where each of its entries landed, oldest first. */
  readonly close: () => readonly BatchReceipt[];
}

/** Where one of a lane's segments landed in its tab's history. */
export interface BatchReceipt {
  readonly tab: Tab;
  /**
   * The history entry the segment became, compared by identity: its index moves when the history
   * limit drops the oldest entry, the entry does not. Null on a tab whose undo a history delegate
   * owns (a shared live document), where the step is the delegate's and no entry names it.
   */
  readonly entry: HistorySnapshot | null;
  readonly turnId: string;
}

interface LaneState {
  readonly owner: ActorRef;
  readonly receipts: BatchReceipt[];
}

interface Segment {
  readonly lane: LaneState;
  readonly docOps: JxDocOpPair[];
  readonly fmOps: TransactionRecord["fmOps"];
  /** False once any write in it could not be inverted, or recorded no ops: the entry snapshots. */
  invertible: boolean;
  readonly selectionBefore: JxPath[];
}

/** The open lanes, by owner id. */
const _lanes = new Map<string, LaneState>();
/** The open segment on each tab: at most one, since a second writer closes the first's. */
const _segments = new Map<Tab, Segment>();
/** The actor {@link runAsActor} is running as, for a writer that cannot pass one. */
let _scopeActor: ActorRef | null = null;

/** Module-level hook invoked when a segment closes (collab flushes its buffered ops as one step). */
export type BatchEndNotifier = (tab: Tab) => void;

let _batchEndNotifier: BatchEndNotifier | null = null;

export function setBatchEndNotifier(fn: BatchEndNotifier | null) {
  _batchEndNotifier = fn;
}

/**
 * Open a lane for `owner`. Every transaction `owner` makes until {@link BatchLane.close} joins it;
 * opening a second lane for the same owner replaces the first, after flushing it.
 */
export function openBatchLane(owner: ActorRef): BatchLane {
  const previous = _lanes.get(owner.id);
  if (previous) {
    flushLane(previous);
  }
  const lane: LaneState = { owner, receipts: [] };
  _lanes.set(owner.id, lane);
  return {
    owner,
    flush: () => flushLane(lane),
    close: () => {
      flushLane(lane);
      if (_lanes.get(owner.id) === lane) {
        _lanes.delete(owner.id);
      }
      return [...lane.receipts];
    },
  };
}

/**
 * Run `fn` with every transaction it makes attributed to `actor`.
 *
 * **Synchronous only.** The scope ends when `fn` returns, before any await inside it resumes, so a
 * write made after an await is the person's again. That is deliberate: a scope that outlived its
 * call would attribute whatever the person did in the meantime to the assistant. A writer that
 * awaits before it writes passes `actor` to {@link transactDoc} instead.
 */
export function runAsActor<T>(actor: ActorRef, fn: () => T): T {
  const previous = _scopeActor;
  _scopeActor = actor;
  try {
    return fn();
  } finally {
    _scopeActor = previous;
  }
}

/**
 * Whether `tab` has an open segment: owned by `actor` when one is given, by anyone otherwise.
 * Collab reads this to buffer the owner's ops until the segment closes.
 */
export function isBatched(tab: Tab, actor?: ActorRef | null): boolean {
  const segment = _segments.get(tab);
  return segment !== undefined && (!actor || segment.lane.owner.id === actor.id);
}

/** Close every open segment of every lane (a project is about to be replaced under them). */
export function flushOpenBatches(): void {
  for (const lane of _lanes.values()) {
    flushLane(lane);
  }
}

function laneOwnedBy(actor: ActorRef): LaneState | null {
  return _lanes.get(actor.id) ?? null;
}

function flushLane(lane: LaneState): void {
  // Deleting the entry being visited is safe: a Map iterator skips removed entries and goes on.
  for (const [tab, segment] of _segments) {
    if (segment.lane === lane) {
      closeSegment(tab, segment);
    }
  }
}

/** Fold a lane owner's transaction into its segment on `tab`, opening the segment if needed. */
function joinSegment(
  lane: LaneState,
  tab: Tab,
  record: TransactionRecord,
  selectionBefore: JxPath[],
): void {
  let segment = _segments.get(tab);
  if (!segment) {
    segment = { docOps: [], fmOps: [], invertible: true, lane, selectionBefore };
    _segments.set(tab, segment);
  }
  segment.docOps.push(...record.docOps);
  segment.fmOps.push(...record.fmOps);
  /* An unrecorded mutation changed the document without saying how, so only a snapshot of the
     result can undo the segment it is in. */
  if (!record.invertible || (record.docOps.length === 0 && record.fmOps.length === 0)) {
    segment.invertible = false;
  }
}

/** A writer other than the segment's owner is about to write `tab`: close the segment first. */
function closeForeignSegment(tab: Tab, writer: ActorRef | null): void {
  const segment = _segments.get(tab);
  if (segment && segment.lane.owner.id !== writer?.id) {
    closeSegment(tab, segment);
  }
}

/** Push the segment as one history entry tagged with its owner, then let collab publish it. */
function closeSegment(tab: Tab, segment: Segment): void {
  _segments.delete(tab);
  const { owner } = segment.lane;
  const turnId = owner.turnId ?? "";
  /* A history delegate owns undo grouping while registered; an entry here would be dead weight.
     The receipt is still issued, with no entry, so Restore can tell a step it cannot check from a
     document the turn never wrote. */
  // The document's own delegate only: a grid's history holds cells, never this step.
  if (_historyDelegates.has(tab)) {
    segment.lane.receipts.push({ entry: null, tab, turnId });
  } else {
    const record: TransactionRecord = {
      docOps: segment.docOps,
      fmOps: segment.fmOps,
      invertible: segment.invertible,
      ops: [],
    };
    pushHistoryEntry(tab, toRaw(tab.doc.document), record, segment.selectionBefore);
    const entry = tab.history.snapshots[tab.history.index]!;
    entry.actor = owner.id;
    if (owner.turnId !== undefined) {
      entry.turnId = owner.turnId;
    }
    segment.lane.receipts.push({ entry, tab, turnId });
  }
  _batchEndNotifier?.(tab);
}

/**
 * Start the tab's history again from its document as it stands: one checkpoint, nothing to undo.
 * Any segment an assistant lane has open on the tab is dropped, so the lane pushes only what it
 * writes after this (studio-ui-guidelines.md §9.2).
 */
export function rebaseHistory(tab: Tab): void {
  _segments.delete(tab);
  tab.history.snapshots = [
    {
      document: jsonClone(toRaw(tab.doc.document)),
      selection: cloneSelection(tab.session.selection),
    },
  ];
  tab.history.index = 0;
}

/**
 * Replace a tab's document with what its file says and re-base the history on it. A reload is not
 * an edit (studio-ui-guidelines.md §9.1): no gate, no entry, no observer, and the tab ends clean.
 * The entries before it describe a tree that is gone, so they are dropped rather than left to write
 * into the new one.
 */
export function reloadDocument(
  tab: Tab,
  document: JxMutableNode,
  frontmatter?: Tab["doc"]["content"]["frontmatter"],
): void {
  tab.doc.document = document;
  if (frontmatter) {
    tab.doc.content.frontmatter = frontmatter;
  }
  tab.doc.dirty = false;
  rebaseHistory(tab);
}

// ─── Undo / Redo ─────────────────────────────────────────────────────────────

/**
 * Per-tab replacement for the built-in op-log history. While a delegate is registered (a collab
 * session's Y.UndoManager), undo/redo route to it and the snapshot history is bypassed — keeping
 * this module free of any yjs knowledge.
 */
export interface HistoryDelegate {
  undo: (tab: Tab) => void;
  redo: (tab: Tab) => void;
  canUndo: (tab: Tab) => boolean;
  canRedo: (tab: Tab) => boolean;
}

const _historyDelegates = new WeakMap<Tab, HistoryDelegate>();

/* A grid's pending cells are their own history, apart from the document's, which a collaboration
   session claims for the same tab (a CSV file). It answers only while the grid says its rows are
   what is on screen, and it answers first: undo and redo step the cells, then the document's own
   history once the cells have no step to take. A grid locked for a save keeps the turn although it
   has no step, or undo would skip the cells being written and take back an older document step.
   Keyed by the raw tab, because the grid registers what `openTab` returned and the toolbar and
   keyboard ask with the reactive `activeTab`. */
const _gridDelegates = new WeakMap<Tab, GridHistoryDelegate>();

export interface GridHistoryDelegate extends HistoryDelegate {
  shown: () => boolean;
  /** True while a save holds the cells: neither history moves until it ends. */
  locked: () => boolean;
}

export function setGridHistoryDelegate(tab: Tab, delegate: GridHistoryDelegate | null) {
  if (delegate) {
    _gridDelegates.set(toRaw(tab), delegate);
  } else {
    _gridDelegates.delete(toRaw(tab));
  }
}

function shownGrid(tab: Tab): GridHistoryDelegate | undefined {
  const grid = _gridDelegates.get(toRaw(tab));
  return grid?.shown() ? grid : undefined;
}

/** Whose turn the next step is; undefined means the tab's own snapshot history. */
function steppingDelegate(tab: Tab, can: "canUndo" | "canRedo"): HistoryDelegate | undefined {
  const grid = shownGrid(tab);
  return grid && (grid.locked() || grid[can](tab)) ? grid : _historyDelegates.get(tab);
}

export function setHistoryDelegate(tab: Tab, delegate: HistoryDelegate | null) {
  if (delegate) {
    _historyDelegates.set(tab, delegate);
  } else {
    _historyDelegates.delete(tab);
  }
}

/** The delegate asked first: a shown grid's, even when the next step would be the document's. */
export function getHistoryDelegate(tab: Tab): HistoryDelegate | null {
  return shownGrid(tab) ?? _historyDelegates.get(tab) ?? null;
}

export function canUndo(tab: Tab): boolean {
  const delegate = steppingDelegate(tab, "canUndo");
  // An open segment is a step that has not been pushed yet; undo closes it and then takes it back.
  return delegate ? delegate.canUndo(tab) : tab.history.index > 0 || _segments.has(tab);
}

export function canRedo(tab: Tab): boolean {
  const delegate = steppingDelegate(tab, "canRedo");
  /* An open segment has already changed the document past the redo stack, and closing it truncates
     that stack, so there is nothing to redo while one is open. */
  return delegate
    ? delegate.canRedo(tab)
    : !_segments.has(tab) && tab.history.index < tab.history.snapshots.length - 1;
}

/** Restore a materialized snapshot state (full-render path). */
function restoreState(tab: Tab, index: number) {
  const { snapshots } = tab.history;
  tab.doc.document = materializeState(snapshots, index);
  const snap = snapshots[index]!;
  tab.session.selection = cloneSelection(toRaw(snap.selection));
}

/** Debug-flag assertion: ops-based undo/redo must land on the same state replay produces. */
function assertHistoryConsistency(tab: Tab, index: number) {
  try {
    if (typeof localStorage === "undefined" || !localStorage.getItem("jx-canvas-debug")) {
      return;
    }
  } catch {
    return;
  }
  const expected = JSON.stringify(materializeState(tab.history.snapshots, index));
  const actual = JSON.stringify(jsonClone(toRaw(tab.doc.document)));
  if (expected !== actual) {
    console.error("jx history: ops-based undo/redo diverged from checkpoint replay", {
      index,
    });
  }
}

/** @param {Tab} tab */
export function undo(tab: Tab) {
  undoWith(tab, steppingDelegate(tab, "canUndo"));
}

/** Undo in the document's history even while a grid is shown: what Restore takes back. */
export function undoDocument(tab: Tab) {
  undoWith(tab, _historyDelegates.get(tab));
}

function undoWith(tab: Tab, delegate: HistoryDelegate | undefined) {
  /* Undo is the person's, so a segment open on this tab closes first and becomes the step undo
     takes back. Without this, ⌘Z mid-turn would skip the assistant's pending edits and undo the
     entry before them, leaving the segment's inverses pointing at a document they no longer fit. */
  closeForeignSegment(tab, null);
  if (delegate) {
    delegate.undo(tab);
    return;
  }
  if (tab.history.index <= 0) {
    return;
  }
  const entry = tab.history.snapshots[tab.history.index]!;
  const inverseOps = patchHistoryEnabled() ? entry.inverseOps : null;
  const fmOps = patchHistoryEnabled() ? entry.fmOps : null;
  if ((inverseOps && inverseOps.length > 0) || (fmOps && fmOps.length > 0)) {
    // Surgical path: apply inverse ops through the normal transaction pipeline (the canvas
    // Patches in place when it can), in reverse recording order.
    const applied = transactDoc(
      tab,
      (t) => {
        if (inverseOps) {
          for (let i = inverseOps.length - 1; i >= 0; i--) {
            applyDocOp(t, toRaw(inverseOps[i]!));
          }
        }
        if (fmOps) {
          for (let i = fmOps.length - 1; i >= 0; i--) {
            const op = toRaw(fmOps[i]!);
            applyFmState(t, op.field, op.before);
          }
        }
      },
      { origin: "history", skipHistory: true },
    );
    /* A REFUSED REPLAY IS NOT A STEP TAKEN. `"history"` is not `"remote"`, so the gate refuses this
       exactly as it refuses a direct edit — and everything below assumed the ops landed. Moving the
       index over a document that did not change desynchronises the log from the tree: the next redo
       replays a forward op onto a state it was never the inverse of, and `doc.dirty` claims an edit
       nobody made. Undo that cannot run is undo that does nothing, which is the honest answer. */
    if (!applied) {
      return;
    }
    tab.session.selection = cloneSelection(toRaw(entry.selectionBefore ?? []));
    tab.history.index -= 1;
    assertHistoryConsistency(tab, tab.history.index);
  } else {
    tab.history.index -= 1;
    restoreState(tab, tab.history.index);
  }
  tab.doc.dirty = true;
}

/** @param {Tab} tab */
export function redo(tab: Tab) {
  // Same as {@link undo}: an open segment is history the redo stack is about to be measured against.
  closeForeignSegment(tab, null);
  const delegate = steppingDelegate(tab, "canRedo");
  if (delegate) {
    delegate.redo(tab);
    return;
  }
  if (tab.history.index >= tab.history.snapshots.length - 1) {
    return;
  }
  const entry = tab.history.snapshots[tab.history.index + 1]!;
  const forwardOps = patchHistoryEnabled() ? entry.forwardOps : null;
  const fmOps = patchHistoryEnabled() ? entry.fmOps : null;
  if ((forwardOps && forwardOps.length > 0) || (fmOps && fmOps.length > 0)) {
    const applied = transactDoc(
      tab,
      (t) => {
        if (forwardOps) {
          for (const op of forwardOps) {
            applyDocOp(t, toRaw(op));
          }
        }
        if (fmOps) {
          for (const op of fmOps) {
            const raw = toRaw(op);
            applyFmState(t, raw.field, raw.after);
          }
        }
      },
      { origin: "history", skipHistory: true },
    );
    // Same as {@link undo}: a refused replay leaves the document alone, so the index must stay
    // Where it is or the log stops describing the tree.
    if (!applied) {
      return;
    }
    tab.session.selection = cloneSelection(toRaw(entry.selection));
    tab.history.index += 1;
    assertHistoryConsistency(tab, tab.history.index);
  } else {
    tab.history.index += 1;
    restoreState(tab, tab.history.index);
  }
  tab.doc.dirty = true;
}

// ─── In-place document mutators ──────────────────────────────────────────────

/**
 * @param {Tab} tab
 * @param {JxPath} parentPath
 * @param {number} index
 * @param {JxMutableNode} nodeDef
 */
export function mutateInsertNode(
  tab: Tab,
  parentPath: JxPath,
  index: number,
  nodeDef: JxMutableNode,
) {
  const parent = getNodeAtPath(tab.doc.document, parentPath);
  if (!parent) {
    return;
  }
  const children = childArray(parent);
  /* Recorded at the slot the node lands in, not the one asked for: `splice` appends past the end,
     and an op naming index 9 of a two-child list replays wrongly anywhere that does not clamp (the
     collab mirror throws on it) and undoes by removing nothing. */
  const slot = insertionSlot(index, children.length);
  children.splice(slot, 0, structuredClone(nodeDef));
  recordPatch({ index: slot, op: "insert", parentPath });
  recordDocOp({
    forward: { index: slot, node: cloneValue(nodeDef), op: "insert-child", parentPath },
    inverse: { index: slot, op: "remove-child", parentPath },
  });
}

/**
 * Remove the node at `path` from its parent's children array.
 *
 * The guard is {@link isSpliceablePath}, not `path.length < 2`: the shorter test admits the
 * Outline's map-template and `$switch`-case rows, whose `parentElementPath` is a children ARRAY
 * rather than a node — `.children.splice` on it throws, and the throw is what left a batch's
 * earlier removals applied and unrecorded.
 *
 * @param {Tab} tab
 * @param {JxPath} path
 */
export function mutateRemoveNode(tab: Tab, path: JxPath) {
  const at = spliceCoordinate(path);
  if (!at) {
    return;
  }
  const { index: idx, parentPath: elemPath } = at;
  /* SAFETY: a spliceable path addresses a member of its parent's children, and every document a
     tab holds is in the static-array member form (`normalizeArrayChildren` runs on load), so the
     parent resolves to a node whose children are an array. The paths that reach here are live ones
     (the pruned selection, an inline edit's own block), so the index names a member and the splice
     removes exactly one. A stale parent path throws (`requireNodeAt`), inside the transaction, which
     rolls back. */
  const [removed] = (
    requireNodeAt(tab.doc.document, elemPath).children as (JxMutableNode | string)[]
  ).splice(idx, 1) as [JxMutableNode | string];
  recordPatch({ op: "remove", path });
  recordDocOp({
    forward: { index: idx, op: "remove-child", parentPath: elemPath },
    inverse: { index: idx, node: cloneValue(removed), op: "insert-child", parentPath: elemPath },
  });
  tab.session.selection = pruneSelection(tab.session.selection, path);
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 */
export function mutateDuplicateNode(tab: Tab, path: JxPath) {
  const at = spliceCoordinate(path);
  if (!at) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, path);
  if (!node) {
    return;
  }
  const { index: idx, parentPath: elemPath } = at;
  const clone = structuredClone(toRaw(node));
  /* SAFETY: `node` resolved above, so its parent does too, and every document a tab holds keeps
     static children arrays (`normalizeArrayChildren` runs on load) — `node` is a member of one. */
  (requireNodeAt(tab.doc.document, elemPath).children as JxMutableNode[]).splice(idx + 1, 0, clone);
  recordPatch({ index: idx + 1, op: "insert", parentPath: elemPath });
  recordDocOp({
    forward: { index: idx + 1, node: cloneValue(clone), op: "insert-child", parentPath: elemPath },
    inverse: { index: idx + 1, op: "remove-child", parentPath: elemPath },
  });
  tab.session.selection = [[...elemPath, "children", idx + 1]];
}

/**
 * Remove every selected node, in ONE transaction and therefore ONE undo step (§6.7).
 *
 * Three things make a batch different from a loop. `structuralBatch` drops paths contained by
 * another selected path — deleting a `<section>` and a paragraph inside it is one deletion — drops
 * paths that name no splice coordinate at all (the document element, a repeater's map template, a
 * `$switch` case, each of which the Outline offers as a ctrl-clickable row), and orders what
 * survives LAST-node-first, so each splice happens above coordinates no later step depends on. A
 * forward loop would delete `children/0` and then `children/1`, which by then is the node that used
 * to be `children/2`.
 *
 * Selection repair is `mutateRemoveNode`'s, applied once per removal: a path is dropped when the
 * node it addresses has gone. With a single path in, that is exactly the old behaviour — the
 * selection ends up empty.
 *
 * @param {Tab} tab
 * @param {readonly JxPath[]} paths
 */
export function mutateRemoveNodes(tab: Tab, paths: readonly JxPath[]) {
  for (const path of structuralBatch(paths)) {
    mutateRemoveNode(tab, path);
  }
}

/**
 * Duplicate every selected node in one transaction, selecting the clones.
 *
 * Same descending order, for the same reason: inserting a clone at `idx + 1` renumbers every later
 * sibling, so the batch starts at the last. The resulting selection is the clones in document
 * order, which means a duplicate-then-duplicate-again walks down the page the way repeating the
 * single-node command always did.
 *
 * @param {Tab} tab
 * @param {readonly JxPath[]} paths
 */
export function mutateDuplicateNodes(tab: Tab, paths: readonly JxPath[]) {
  let clones: JxPath[] = [];
  for (const path of structuralBatch(paths)) {
    const before = tab.session.selection;
    mutateDuplicateNode(tab, path);
    const made = primarySelection(tab.session.selection);
    const at = spliceCoordinate(made);
    // `mutateDuplicateNode` refuses a path that addresses nothing and leaves the selection alone;
    // Only a real insertion contributes a clone, and it selects the clone at a splice coordinate.
    if (!made || !at || tab.session.selection === before) {
      continue;
    }
    // Descending order keeps the ORIGINALS valid, but not the clones already made: this insertion
    // Sits before them, so every one of their coordinates moved up by one. Translating them here
    // Is the difference between "the copies are selected" and "two of the originals are".
    clones = clones.map((clone) => shiftPrefixedIndex(at.parentPath, clone, at.index, 1, true));
    clones.unshift(made);
  }
  if (clones.length > 0) {
    tab.session.selection = clones;
  }
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} wrapperTag
 */
export function mutateWrapNode(tab: Tab, path: JxPath, wrapperTag = "div") {
  const at = spliceCoordinate(path);
  if (!at) {
    return;
  }
  const node = getNodeAtPath(tab.doc.document, path);
  if (!node) {
    return;
  }
  const { index: idx, parentPath: elemPath } = at;
  const wrapper = {
    children: [structuredClone(toRaw(node))],
    tagName: wrapperTag,
  };
  const original = cloneValue(node);
  /* SAFETY: `node` resolved above, so its parent does too, and every document a tab holds keeps
     static children arrays (`normalizeArrayChildren` runs on load) — `node` is a member of one. */
  (requireNodeAt(tab.doc.document, elemPath).children as JxMutableNode[]).splice(idx, 1, wrapper);
  recordPatch({ op: "replace", path });
  recordDocOp({
    forward: { index: idx, node: cloneValue(wrapper), op: "set-child", parentPath: elemPath },
    inverse: { index: idx, node: original, op: "set-child", parentPath: elemPath },
  });
  tab.session.selection = [[...elemPath, "children", idx]];
}

/**
 * @param {Tab} tab
 * @param {JxPath} fromPath
 * @param {JxPath} toParentPath
 * @param {number} toIndex
 */
export function mutateMoveNode(tab: Tab, fromPath: JxPath, toParentPath: JxPath, toIndex: number) {
  const doc = tab.doc.document;
  const move = planMove(doc, fromPath, toParentPath, toIndex);
  if (!move) {
    return;
  }
  const { forward, inverse } = move;
  /* SAFETY: `planMove` resolved both parents as nodes, and the source's children as a static
     array holding a child at `fromIndex`. */
  const fromParent = getNodeAtPath(doc, forward.fromParentPath)!;
  const toParent = getNodeAtPath(doc, toParentPath)!;
  // SAFETY: as above, the source parent's children are a static array (`planMove` checked).
  const [node] = (fromParent.children as (JxMutableNode | string)[]).splice(forward.fromIndex, 1);
  childArray(toParent).splice(forward.toIndex, 0, node!);
  recordPatch({ fromPath, op: "move", toIndex: forward.toIndex, toParentPath });
  recordDocOp({ forward, inverse });

  /* The moved node's own post-move path is where its inverse picks it up. Writing the target path
     as given would be wrong whenever the removal renumbered it: moving `children/0` into
     `children/2` lands inside what is now `children/1`. */
  if (pathsEqual(primarySelection(tab.session.selection), fromPath)) {
    tab.session.selection = [[...inverse.fromParentPath, "children", inverse.fromIndex]];
  }
}

/**
 * Set (or, for an empty value, delete) one property on the node `path` names.
 *
 * **A path that no longer resolves is a no-op, not a throw.** `getNodeAtPath` answers `undefined`
 * for a coordinate that has been deleted, and `node[key]` on that is `undefined is not an object` —
 * an exception thrown from inside a mutation, which {@link transactDoc} correctly rolls back and
 * rethrows into whatever asked for the edit. For a panel that is one stale click; for the dock's
 * debounced body commit it escaped through `commitBufferWrites` and out of the dock's
 * `afterRender`, aborting the repaint with the editor undisposed and its 500ms timer still armed.
 * Deletions arrive from collaborators and from the author's own undo while an editor is open, so a
 * stale path is an ordinary state of the document rather than a programming error, and the ordinary
 * answer is to change nothing. Callers that must distinguish "wrote" from "nothing to write to"
 * resolve the node themselves first — `panels/editors.ts`'s `bodyWriter` does exactly that.
 *
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} key
 * @param {JxNodeValue} value
 */
export function mutateUpdateProperty(tab: Tab, path: JxPath, key: string, value?: JxNodeValue) {
  const node = getNodeAtPath(tab.doc.document, path);
  if (!node) {
    return;
  }
  const prev = node[key];
  const before = cloneValue(prev);
  if (value === undefined || value === null || value === "") {
    delete node[key];
  } else {
    node[key] = value;
  }
  recordDocOp(setKeyPair(path, key, before, cloneValue(node[key])));
  // Replacing the children replaces every node under them, so nothing selected there survives.
  if (key === "children") {
    tab.session.selection = pruneSelection(tab.session.selection, [...path, "children"]);
  }
  if (key === "textContent") {
    recordPatch({ op: "set-text", path });
  } else if (key === "style") {
    recordPatch({ op: "set-style", path });
  } else {
    // Event-binding edits are invisible on the canvas (stripped in design/edit renders); the
    // Deleted-value case checks the previous value since the new one is gone.
    const bindingValue = value === undefined || value === null || value === "" ? prev : value;
    const isEvent = key.startsWith("on") && isEventBinding(bindingValue);
    recordPatch({ isEvent, key, op: "set-prop", path });
  }
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateStyle(
  tab: Tab,
  path: JxPath,
  prop: string,
  value: string | { $ref: string } | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  if (value === undefined || value === "") {
    delete node.style[prop];
  } else {
    node.style[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} attr
 * @param {JxAttributeValue | undefined} value - A literal, `$ref` binding, or `${}` template.
 */
export function mutateUpdateAttribute(
  tab: Tab,
  path: JxPath,
  attr: string,
  value?: JxAttributeValue | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const attrsBefore = cloneValue(node.attributes);
  if (!node.attributes) {
    node.attributes = {};
  }
  if (value === undefined || value === "") {
    delete node.attributes[attr];
  } else {
    node.attributes[attr] = value;
  }
  if (Object.keys(node.attributes).length === 0) {
    delete node.attributes;
  }
  recordDocOp(setKeyPair(path, "attributes", attrsBefore, cloneValue(node.attributes)));
  recordPatch({ attr, op: "set-attr", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} mediaName
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateMediaStyle(
  tab: Tab,
  path: JxPath,
  mediaName: string,
  prop: string,
  value: string | undefined,
) {
  if (!mediaName) {
    return mutateUpdateStyle(tab, path, prop, value);
  }
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  const key = `@${mediaName}`;
  const media = ensureNestedStyle(node.style, key);
  if (value === undefined || value === "") {
    delete media[prop];
    if (Object.keys(media).length === 0) {
      delete node.style[key];
    }
  } else {
    media[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} selector
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateNestedStyle(
  tab: Tab,
  path: JxPath,
  selector: string,
  prop: string,
  value: string | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  const block = ensureNestedStyle(node.style, selector);
  if (value === undefined || value === "") {
    delete block[prop];
    if (Object.keys(block).length === 0) {
      delete node.style[selector];
    }
  } else {
    block[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} mediaName
 * @param {string} selector
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateMediaNestedStyle(
  tab: Tab,
  path: JxPath,
  mediaName: string,
  selector: string,
  prop: string,
  value: string | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  const key = `@${mediaName}`;
  const media = ensureNestedStyle(node.style, key);
  const block = ensureNestedStyle(media, selector);
  if (value === undefined || value === "") {
    delete block[prop];
    if (Object.keys(block).length === 0) {
      delete media[selector];
    }
    if (Object.keys(media).length === 0) {
      delete node.style[key];
    }
  } else {
    block[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * Drop every level of `stylePath` a deletion has just left empty, DEEPEST FIRST.
 *
 * Emptying the leaf usually empties its parent with it — `["table", "th"]` losing its last
 * declaration leaves `table` holding nothing — and an empty object still serialises, so it reaches
 * the file, the diff, and every equality check the collab layer makes. Every other style writer in
 * this module is careful about that; these two were not.
 *
 * The walk this replaces went top-down and stopped at the first empty level it found, which is the
 * one order that cannot work: on the way down the shallow levels are still non-empty _because_ the
 * leaf it is looking for is inside them, so it deleted the leaf and returned with every ancestor
 * left behind. Writing then deleting `["table", "th"]` on a node with no style at all produced `{
 * table: {} }` — a style the author never wrote, on a node that should have had none, because
 * `ensureNestedStyle` creates the intermediates on the way in.
 *
 * @param {JxStyle} root - The object `stylePath[0]` is a key of: a node's `style`, or a media
 *   block.
 * @param {string[]} stylePath
 */
function pruneEmptyStylePath(root: JxStyle, stylePath: string[]) {
  // Each entry holds the segment at its own index; an absent (or scalar) one ends the descent.
  const owners: JxStyle[] = [root];
  for (const seg of stylePath) {
    const next = getNestedStyle(owners.at(-1), seg);
    if (!next) {
      break;
    }
    owners.push(next);
  }
  for (let i = owners.length - 2; i >= 0; i--) {
    const owner = owners[i]!;
    const seg = stylePath[i]!;
    const block = getNestedStyle(owner, seg);
    // Re-read rather than reuse `owners[i + 1]`: the level below may have gone this same loop.
    if (block && Object.keys(block).length === 0) {
      delete owner[seg];
    }
  }
}

/**
 * Update a style property at a nested style path (e.g., ["table", "th"]). Creates intermediate
 * objects as needed.
 *
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string[]} stylePath
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateNestedStylePath(
  tab: Tab,
  path: JxPath,
  stylePath: string[],
  prop: string,
  value: string | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  let obj = node.style;
  for (const seg of stylePath) {
    obj = ensureNestedStyle(obj, seg);
  }
  if (value === undefined || value === "") {
    delete obj[prop];
    pruneEmptyStylePath(node.style, stylePath);
  } else {
    obj[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * Update a style property at a nested style path within a media query.
 *
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} mediaName
 * @param {string[]} stylePath
 * @param {string} prop
 * @param {string | undefined} value
 */
export function mutateUpdateMediaNestedStylePath(
  tab: Tab,
  path: JxPath,
  mediaName: string,
  stylePath: string[],
  prop: string,
  value: string | undefined,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (!node.style) {
    node.style = {};
  }
  const key = `@${mediaName}`;
  const media = ensureNestedStyle(node.style, key);
  let obj = media;
  for (const seg of stylePath) {
    obj = ensureNestedStyle(obj, seg);
  }
  if (value === undefined || value === "") {
    delete obj[prop];
    pruneEmptyStylePath(media, stylePath);
    if (Object.keys(media).length === 0) {
      delete node.style[key];
    }
  } else {
    obj[prop] = value;
  }
  if (Object.keys(node.style).length === 0) {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {Record<string, string | undefined> | undefined} style
 */
export function mutateReplaceStyle(tab: Tab, path: JxPath, style: JxStyle | undefined) {
  const node = requireNodeAt(tab.doc.document, path);
  const styleBefore = cloneValue(node.style);
  if (style && Object.keys(style).length > 0) {
    node.style = style;
  } else {
    delete node.style;
  }
  recordDocOp(setKeyPair(path, "style", styleBefore, cloneValue(node.style)));
  recordPatch({ op: "set-style", path });
}

/**
 * @param {Tab} tab
 * @param {string} name
 * @param {Record<string, JsonValue>} def
 */
export function mutateAddDef(tab: Tab, name: string, def: Record<string, JsonValue>) {
  const doc = tab.doc.document;
  const before = cloneValue(doc.state);
  if (!doc.state) {
    doc.state = {};
  }
  doc.state[name] = def;
  recordDocOp(setKeyPair([], "state", before, cloneValue(doc.state)));
  recordPatch({ key: "state", op: "doc-meta" });
}

/**
 * @param {Tab} tab
 * @param {string} name
 */
export function mutateRemoveDef(tab: Tab, name: string) {
  const doc = tab.doc.document;
  if (doc.state) {
    const before = cloneValue(doc.state);
    delete doc.state[name];
    if (Object.keys(doc.state).length === 0) {
      delete doc.state;
    }
    recordDocOp(setKeyPair([], "state", before, cloneValue(doc.state)));
    recordPatch({ key: "state", op: "doc-meta" });
    retargetObserved(tab, name, null);
  }
}

/**
 * @param {Tab} tab
 * @param {string} name
 * @param {Record<string, JsonValue>} updates
 */
export function mutateUpdateDef(
  tab: Tab,
  name: string,
  updates: Record<string, JxDocumentValue | undefined>,
) {
  const doc = tab.doc.document;
  const stateBefore = cloneValue(doc.state);
  if (!doc.state) {
    doc.state = {};
  }
  const existing = doc.state[name];
  /* SAFETY: what is left after null, primitives and arrays is one of the object entry forms (an
     expanded signal, or a function, prototype, expression or server-function def). Each is a plain
     record whose keys the loop below edits one by one, and JxStateObject is the open record that
     edit needs; nothing here relies on a member that only one of the forms carries. */
  const entry: JxStateObject =
    existing == null
      ? {}
      : !isNonNullObject(existing) || Array.isArray(existing)
        ? { default: existing }
        : (existing as JxStateObject);
  doc.state[name] = entry;
  Object.assign(entry, updates);
  for (const k of Object.keys(entry)) {
    if (entry[k] === undefined || entry[k] === null) {
      delete entry[k];
    }
  }
  recordDocOp(setKeyPair([], "state", stateBefore, cloneValue(doc.state)));
  recordPatch({ key: "state", op: "doc-meta" });
}

/**
 * @param {Tab} tab
 * @param {string} oldName
 * @param {string} newName
 */
export function mutateRenameDef(tab: Tab, oldName: string, newName: string) {
  const doc = tab.doc.document;
  if (!doc.state || !doc.state[oldName]) {
    return;
  }
  const before = cloneValue(doc.state);
  doc.state[newName] = doc.state[oldName];
  delete doc.state[oldName];
  const moved = doc.state[newName];
  if (isNonNullObject(moved) && !Array.isArray(moved) && "attribute" in moved) {
    // The entry's own attribute annotation follows its key's spelling, or goes with its reflects.
    const spelling = observedAttributeFor(newName);
    if (spelling === null) {
      delete moved.attribute;
      delete moved.reflects;
    } else {
      moved.attribute = spelling;
    }
  }
  recordDocOp(setKeyPair([], "state", before, cloneValue(doc.state)));
  recordPatch({ key: "state", op: "doc-meta" });
  retargetObserved(tab, oldName, newName);
}

/**
 * Write the root `observedAttributes` list; an empty list deletes the key.
 *
 * @param {Tab} tab
 * @param {string[]} names
 */
export function mutateSetObservedAttributes(tab: Tab, names: string[]) {
  const doc = tab.doc.document;
  const before = cloneValue(doc.observedAttributes);
  if (names.length === 0) {
    delete doc.observedAttributes;
  } else {
    doc.observedAttributes = [...names];
  }
  recordDocOp(setKeyPair([], "observedAttributes", before, cloneValue(doc.observedAttributes)));
  recordPatch({ key: "observedAttributes", op: "doc-meta" });
}

/**
 * Carry the observed names that write `oldKey` to `newKey`'s spelling, or drop them when `newKey`
 * is `null` or has none. No list, no op.
 *
 * @param {Tab} tab
 * @param {string} oldKey
 * @param {string | null} newKey
 */
function retargetObserved(tab: Tab, oldKey: string, newKey: string | null) {
  const list = tab.doc.document.observedAttributes;
  if (!Array.isArray(list) || !list.some((name) => attributeStateKey(name) === oldKey)) {
    return;
  }
  const spelling = newKey === null ? null : observedAttributeFor(newKey);
  const next: string[] = [];
  for (const name of list) {
    const carried = attributeStateKey(name) === oldKey ? spelling : name;
    if (carried !== null && !next.includes(carried)) {
      next.push(carried);
    }
  }
  mutateSetObservedAttributes(tab, next);
}

/**
 * Observe an attribute: append it to the root list and, on a typed entry, write the same name as
 * the entry's `attribute`. Any other entry gets only the list write, so no write leaves a document
 * the schema rejects.
 *
 * @param {Tab} tab
 * @param {string} name
 */
export function mutateObserveAttribute(tab: Tab, name: string) {
  const list = tab.doc.document.observedAttributes ?? [];
  if (!list.includes(name)) {
    mutateSetObservedAttributes(tab, [...list, name]);
  }
  const key = attributeStateKey(name);
  if (isExpandedSignal(tab.doc.document.state?.[key])) {
    mutateUpdateDef(tab, key, { attribute: name });
  }
}

/**
 * Stop observing an attribute: drop it from the root list; the entry that names it loses
 * `attribute` and `reflects`.
 *
 * @param {Tab} tab
 * @param {string} name
 */
export function mutateUnobserveAttribute(tab: Tab, name: string) {
  const doc = tab.doc.document;
  mutateSetObservedAttributes(
    tab,
    (doc.observedAttributes ?? []).filter((n) => n !== name),
  );
  for (const [key, entry] of Object.entries(doc.state ?? {})) {
    if (isNonNullObject(entry) && !Array.isArray(entry) && entry.attribute === name) {
      mutateUpdateDef(tab, key, { attribute: undefined, reflects: undefined });
    }
  }
}

/**
 * Repair an entry whose `attribute` no observed name writes: observe it under its own spelling, or
 * clear `attribute` and `reflects` when the key has none.
 *
 * @param {Tab} tab
 * @param {string} key
 */
export function mutateRepairAttribute(tab: Tab, key: string) {
  const spelling = observedAttributeFor(key);
  if (spelling === null) {
    mutateUpdateDef(tab, key, { attribute: undefined, reflects: undefined });
    return;
  }
  mutateUpdateDef(tab, key, { attribute: spelling });
  mutateObserveAttribute(tab, spelling);
}

/**
 * @param {Tab} tab
 * @param {string} name
 * @param {string | undefined} query
 */
export function mutateUpdateMedia(tab: Tab, name: string, query?: string | undefined) {
  const doc = tab.doc.document;
  const mediaBefore = cloneValue(doc.$media);
  if (!doc.$media) {
    doc.$media = {};
  }
  if (query === undefined || query === "") {
    delete doc.$media[name];
    if (Object.keys(doc.$media).length === 0) {
      delete doc.$media;
    }
  } else {
    doc.$media[name] = query;
  }
  recordDocOp(setKeyPair([], "$media", mediaBefore, cloneValue(doc.$media)));
  recordPatch({ key: "$media", op: "doc-meta" });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} propName
 * @param {JsonValue} value
 */
export function mutateUpdateProp(tab: Tab, path: JxPath, propName: string, value: JsonValue) {
  const node = requireNodeAt(tab.doc.document, path);
  const propsBefore = cloneValue(node.$props);
  if (!node.$props) {
    node.$props = {};
  }
  if (value === undefined || value === null || value === "") {
    delete node.$props[propName];
  } else {
    node.$props[propName] = value;
  }
  if (Object.keys(node.$props).length === 0) {
    delete node.$props;
  }
  recordDocOp(setKeyPair(path, "$props", propsBefore, cloneValue(node.$props)));
  recordPatch({ op: "replace", path });
}

/**
 * Write a component instance's prop where the instance delivers it (studio.md §8.2.6).
 *
 * `$props` is one route of five (`utils/prop-source.ts` lists them), and writing it while the value
 * lives in another leaves two sources for one rendered value. So the value goes back where it won:
 * a `props.*` attribute keeps a literal string, a reflected attribute keeps a literal scalar, a
 * top-level key keeps anything, and a `data-jx-props` payload keeps plain JSON. A value the route
 * cannot carry (a binding, a number or a boolean in the `props.*` shorthand; an object or a binding
 * in an attribute, which the runtime reads once at connection; a binding in the payload) MOVES to
 * `$props`. A prop nothing on the instance supplies is written to `$props`, as it always was.
 *
 * Every write leaves the prop ONE source: the other places that also name it, which the winner was
 * shadowing, are removed in the same transaction, and clearing (`undefined`) removes all of them,
 * so a shadowed value never resurfaces when the winner goes. On a route other than `$props` an
 * empty string is a value, kept where it is: a field emptied on the way to new text must not drop
 * the prop out of the attribute it lives in. On `$props` it clears, as `mutateUpdateProp` always
 * has.
 *
 * Call it inside `transactDoc`; the sources are read at write time, so a write follows an edit made
 * since the panel last rendered.
 */
export function mutateUpdateInstanceProp(
  tab: Tab,
  path: JxPath,
  prop: string,
  value?: JsonValue,
): void {
  const node = requireNodeAt(tab.doc.document, path);
  const [winner, ...shadowed] = propSources(node, prop);
  const clearing = value === undefined || value === null;
  const inPlace =
    !clearing &&
    winner !== undefined &&
    winner.route !== "$props" &&
    routeCarries(winner, prop, value);
  for (const source of inPlace ? shadowed : [winner, ...shadowed]) {
    if (source && source.route !== "$props") {
      writePropSource(tab, path, node, source);
    }
  }
  if (inPlace) {
    writePropSource(tab, path, node, winner, value);
    return;
  }
  /* SAFETY: `mutateUpdateProp` reads an absent value as a deletion, exactly as the callers that pass
     it a cleared control's `undefined` already rely on. */
  mutateUpdateProp(tab, path, prop, value as JsonValue);
}

/** Whether `source`'s route can hold `value` without changing what it means. */
function routeCarries(source: PropSource, prop: string, value: JsonValue): boolean {
  switch (source.route) {
    case "props-attribute": {
      return shorthandCarries(prop, value);
    }
    case "attribute": {
      // Read off the element once, at connection: a binding here would freeze at its first value.
      return !isNonNullObject(value) && !isTemplateString(value);
    }
    case "payload": {
      // The payload is parsed, never evaluated: a binding written into it would render as its text.
      return !isRef(value) && !isTemplateString(value);
    }
    default: {
      return true;
    }
  }
}

/**
 * Set (or, with `undefined`, remove) the value at one non-`$props` source. Unlike the general
 * attribute and property writers, an empty string is written rather than read as a deletion.
 */
function writePropSource(
  tab: Tab,
  path: JxPath,
  node: JxMutableNode,
  source: PropSource,
  value?: JsonValue,
): void {
  switch (source.route) {
    case "property": {
      const before = cloneValue(node[source.key]);
      if (value === undefined) {
        delete node[source.key];
      } else {
        node[source.key] = value;
      }
      recordDocOp(setKeyPair(path, source.key, before, cloneValue(node[source.key])));
      recordPatch({ key: source.key, op: "set-prop", path });
      return;
    }
    case "payload": {
      const payload = { ...payloadOf(node) };
      if (value === undefined) {
        delete payload[source.key];
      } else {
        payload[source.key] = value;
      }
      const next = Object.keys(payload).length > 0 ? JSON.stringify(payload) : undefined;
      mutateUpdateAttribute(tab, path, PAYLOAD_ATTRIBUTE, next);
      return;
    }
    default: {
      const before = cloneValue(node.attributes);
      node.attributes ??= {};
      const attrs = node.attributes;
      if (value === undefined) {
        delete attrs[source.key];
      } else {
        /* SAFETY: `routeCarries` admitted only a string for the shorthand and a literal scalar for a
           reflected attribute, which is what an attribute value is. */
        attrs[source.key] = value as JxAttributeValue;
      }
      if (Object.keys(attrs).length === 0) {
        delete node.attributes;
      }
      recordDocOp(setKeyPair(path, "attributes", before, cloneValue(node.attributes)));
      recordPatch({ attr: source.key, op: "set-attr", path });
    }
  }
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} caseName
 * @param {JxMutableNode} [caseDef]
 */
export function mutateAddSwitchCase(
  tab: Tab,
  path: JxPath,
  caseName: string,
  caseDef?: JxMutableNode,
) {
  const node = requireNodeAt(tab.doc.document, path);
  const before = cloneValue(node.cases);
  if (!node.cases) {
    node.cases = {};
  }
  node.cases[caseName] = caseDef || { tagName: "div", textContent: caseName };
  recordDocOp(setKeyPair(path, "cases", before, cloneValue(node.cases)));
  recordPatch({ op: "replace", path });
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} caseName
 */
export function mutateRemoveSwitchCase(tab: Tab, path: JxPath, caseName: string) {
  const node = requireNodeAt(tab.doc.document, path);
  if (node.cases) {
    const before = cloneValue(node.cases);
    delete node.cases[caseName];
    recordDocOp(setKeyPair(path, "cases", before, cloneValue(node.cases)));
    recordPatch({ op: "replace", path });
  }
}

/**
 * @param {Tab} tab
 * @param {JxPath} path
 * @param {string} oldName
 * @param {string} newName
 */
export function mutateRenameSwitchCase(tab: Tab, path: JxPath, oldName: string, newName: string) {
  const node = requireNodeAt(tab.doc.document, path);
  if (!node.cases || !node.cases[oldName]) {
    return;
  }
  const before = cloneValue(node.cases);
  node.cases[newName] = node.cases[oldName];
  delete node.cases[oldName];
  recordDocOp(setKeyPair(path, "cases", before, cloneValue(node.cases)));
  recordPatch({ op: "replace", path });
}

// ─── Frontmatter ─────────────────────────────────────────────────────────────

/**
 * Update a frontmatter field on a tab. Records a frontmatter op; call it inside a transaction.
 *
 * @param {Tab} tab
 * @param {string} field
 * @param {JsonValue} value
 */
export function mutateUpdateFrontmatter(tab: Tab, field: string, value?: JsonValue) {
  const fm = tab.doc.content.frontmatter;
  const before = Object.hasOwn(fm, field) ? cloneValue(fm[field]) : undefined;
  const deletes = value === undefined || value === null || value === "";
  if (deletes) {
    delete fm[field];
  } else {
    fm[field] = value;
  }
  const after = deletes ? undefined : cloneValue(value);
  recordFmOp({ after, before, field });
  tab.doc.dirty = true;
}

/**
 * Restore a frontmatter key to a recorded history state: `undefined` means the key was absent.
 * Unlike `mutateUpdateFrontmatter`, values like `""`/`false`/`null` are written verbatim (source
 * round-trips can put them there) and no fm op is recorded — history replay must not re-record.
 */
function applyFmState(tab: Tab, field: string, value: JxDocumentValue | undefined) {
  if (value === undefined) {
    delete tab.doc.content.frontmatter[field];
  } else {
    tab.doc.content.frontmatter[field] = value;
  }
}

/**
 * Replace the whole document, and its frontmatter when given, with a parsed copy, so the Code
 * view's commit is one entry like any other. One root `set-key` pair is recorded per key, ordered
 * so that redo rebuilds `next`'s key order and undo rebuilds the old one; frontmatter values are
 * written verbatim (a source round trip can put `""` and `null` there). Records no patch op, so the
 * canvas takes the full render. Call it inside a transaction (studio-ui-guidelines.md §9.1).
 */
export function mutateReplaceDocument(
  tab: Tab,
  next: JxMutableNode,
  frontmatter?: Tab["doc"]["content"]["frontmatter"],
) {
  const doc = tab.doc.document;
  for (const [key, old] of Object.entries(doc).toReversed()) {
    const before = cloneValue(old);
    Reflect.deleteProperty(doc, key);
    recordDocOp({
      forward: { key, op: "set-key", path: [] },
      inverse: { key, op: "set-key", path: [], value: before },
    });
  }
  for (const [key, value] of Object.entries(next)) {
    Object.assign(doc, { [key]: value });
    recordDocOp({
      forward: { key, op: "set-key", path: [], value: cloneValue(value) },
      inverse: { key, op: "set-key", path: [] },
    });
  }
  if (!frontmatter) {
    return;
  }
  const fm = tab.doc.content.frontmatter;
  for (const [field, old] of Object.entries(fm).toReversed()) {
    const before = cloneValue(old);
    delete fm[field];
    recordFmOp({ before, field });
  }
  for (const [field, value] of Object.entries(frontmatter)) {
    const after = cloneValue(value);
    fm[field] = after;
    recordFmOp({ after, field });
  }
}
