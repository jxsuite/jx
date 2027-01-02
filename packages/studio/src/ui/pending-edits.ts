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

/** The fields that write when they are left: project settings and a picture's details. */
const WRITES_ON_LEAVE = "[part=settings], [part=media-library] [part=detail]";

/**
 * For the page's unload, where nothing is left and so no `change` comes: watch what is typed into
 * the fields that write on it, and return the call that hands the focused one its `change`. It
 * answers true when there was something to write, so the unload can be held long enough to write
 * it.
 */
export function watchTypedFields(root: Document): () => boolean {
  // The one being typed in. A kit control commits from its own element, which holds the input.
  let typed: EventTarget | null = null;
  root.addEventListener(
    "input",
    (e) => {
      typed = e.target;
    },
    true,
  );
  root.addEventListener(
    "change",
    (e) => {
      if (e.target instanceof Node && typed instanceof Node && e.target.contains(typed)) {
        typed = null;
      }
    },
    true,
  );
  return () => {
    const field = root.activeElement;
    if (!field || field !== typed || !field.closest(WRITES_ON_LEAVE)) {
      return false;
    }
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
}
