/**
 * Every field write that is waiting out a typing pause (`studio-ui-guidelines.md` §4.4), so that a
 * save, an undo, a close or a page unload can write them first. A key chord moves no focus, so no
 * `change` event comes to do it.
 */

const waiting = new Set<() => void>();

/** A write that has been put off: `cancel` forgets it. */
export interface DeferredEdit {
  cancel: () => void;
}

/** Run `write` after `ms`, or sooner when {@link flushPendingEdits} asks. */
export function deferEdit(write: () => void, ms: number): DeferredEdit {
  // Held in a box: a stubbed clock may fire the write before `setTimeout` returns.
  const armed = new Map<"timer", ReturnType<typeof setTimeout>>();
  const cancel = (): void => {
    clearTimeout(armed.get("timer"));
    waiting.delete(run);
  };
  const run = (): void => {
    cancel();
    write();
  };
  waiting.add(run);
  armed.set("timer", setTimeout(run, ms));
  return { cancel };
}

/** Write everything still waiting, in the order it was armed. */
export function flushPendingEdits(): void {
  // A snapshot, so a write that arms another leaves the new one to its own pause.
  const due = new Set(waiting);
  for (const run of due) {
    // An earlier write in this pass may have cancelled it.
    if (waiting.has(run)) {
      run();
    }
  }
}
