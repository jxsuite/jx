/**
 * Field-input.ts — the Content tab's draft layer, and the keyed pause-then-change writer other
 * fields share.
 *
 * The draft layer is Studio's store for half-typed text keyed to a node (`studio.md` §6.1). While a
 * field is focused/edited, its in-progress text lives in a per-key DRAFT, decoupled from the
 * document, and the visible value is always `getFieldValue(key, committed)` — so a render that
 * slips through mid-edit never resets the field to a stale value. The draft is cleared on
 * blur/Enter, after which the field reflects the committed (possibly normalized) document value.
 * When the writes happen, and after what delay, is `studio-ui-guidelines.md` §4.4.
 *
 * The controls themselves are Jx documents, which read and write this layer through the panel that
 * draws them; the dock around them no longer repaints on every keystroke (its chrome is a Jx
 * document, and a binding whose value did not move writes nothing), which is what keeps the panel
 * from re-rendering at all while a field is focused.
 */

import { INPUT_DEBOUNCE } from "./timing";
import { deferEdit } from "./pending-edits";
import type { DeferredEdit } from "./pending-edits";

interface DraftEntry {
  value: string;
  timer?: DeferredEdit;
}

/** Active per-field drafts, keyed by a stable field key. */
const _drafts = new Map<string, DraftEntry>();

/** The committed value to show for a field — the live draft while editing, else `committed`. */
export function getFieldValue(key: string, committed: string): string {
  const d = _drafts.get(key);
  return d ? d.value : committed;
}

/** Whether a draft is currently being edited for `key`. */
export function hasDraft(key: string): boolean {
  return _drafts.has(key);
}

/** Record the in-progress value for a field without committing it. */
export function setDraft(key: string, value: string): void {
  const d = _drafts.get(key);
  if (d) {
    d.value = value;
  } else {
    _drafts.set(key, { value });
  }
}

/** Discard a field's draft (and cancel any pending debounced commit). */
export function clearDraft(key: string): void {
  const d = _drafts.get(key);
  if (d?.timer) {
    d.timer.cancel();
  }
  _drafts.delete(key);
}

/**
 * Schedule a debounced commit of the current draft, KEEPING the draft afterwards so the field stays
 * controlled by the in-progress text until the user blurs. The committed value flows to the
 * document (live preview) while the cursor/text stay untouched. Exported for unit testing.
 */
export function scheduleDraftCommit(key: string, ms: number, commit: (v: string) => void): void {
  const d = _drafts.get(key);
  if (!d) {
    return;
  }
  if (d.timer) {
    d.timer.cancel();
  }
  d.timer = deferEdit(() => {
    const cur = _drafts.get(key);
    if (!cur) {
      return;
    }
    delete cur.timer;
    commit(cur.value);
  }, ms);
}

/**
 * Flush a field's draft immediately (blur/Enter): commit the latest value and clear the draft so
 * the field reflects the committed document value on the next render.
 */
export function commitField(key: string, commit: (v: string) => void): void {
  const d = _drafts.get(key);
  if (!d) {
    return;
  }
  if (d.timer) {
    d.timer.cancel();
  }
  const { value } = d;
  _drafts.delete(key);
  commit(value);
}

/** A keyed set of pending text writes: a keystroke arms one, `change` writes it at once. */
export interface FieldCommits {
  /** A keystroke: re-arm `key`'s timer and write `value` once typing pauses. */
  edit: (key: string, value: string, write: (value: string) => void, ms?: number) => void;
  /** A change: cancel `key`'s timer and write `value` now. */
  commit: (key: string, value: string, write: (value: string) => void) => void;
  /** Write every pending edit now, in the order the keys were first typed. */
  flush: () => void;
  /** Cancel every pending edit without writing. */
  drop: () => void;
}

/**
 * A fresh set of per-key pause-then-change writers (`studio-ui-guidelines.md` §4.4). The timer
 * deletes its entry before it writes, so a write that types again re-arms cleanly.
 */
export function fieldCommits(): FieldCommits {
  const pending = new Map<
    string,
    { timer: DeferredEdit; value: string; write: (value: string) => void }
  >();
  return {
    commit(key, value, write) {
      const entry = pending.get(key);
      if (entry) {
        entry.timer.cancel();
        pending.delete(key);
      }
      write(value);
    },
    drop() {
      for (const entry of pending.values()) {
        entry.timer.cancel();
      }
      pending.clear();
    },
    edit(key, value, write, ms = INPUT_DEBOUNCE) {
      const entry = pending.get(key);
      if (entry) {
        entry.timer.cancel();
      }
      const timer = deferEdit(() => {
        pending.delete(key);
        write(value);
      }, ms);
      // Re-setting an existing key keeps its first-typed position, which is the order `flush` uses.
      pending.set(key, { timer, value, write });
    },
    flush() {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) {
        entry.timer.cancel();
        entry.write(entry.value);
      }
    },
  };
}
