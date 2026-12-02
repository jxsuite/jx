/**
 * Patch-based history: forward/inverse doc-op replay, checkpoints, and undo/redo equivalence. The
 * core invariant — undoing everything reproduces the initial document exactly, redoing everything
 * reproduces the final document — is exercised over randomized op sequences.
 */
import "./with-dom.js";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { toRaw } from "../src/reactivity";
import { jsonClone } from "../src/utils/studio-utils";
import { closeAllTabs, openTab } from "../src/workspace/workspace";
import { childList } from "../src/state";
import {
  mutateUpdateFrontmatter,
  mutateDuplicateNode,
  mutateInsertNode,
  mutateMoveNode,
  mutateRemoveNode,
  mutateReplaceDocument,
  mutateReplaceStyle,
  mutateUpdateAttribute,
  mutateUpdateProperty,
  mutateUpdateStyle,
  mutateWrapNode,
  openBatchLane,
  rebaseHistory,
  redo,
  reloadDocument,
  setTransactGate,
  transact,
  transactDoc,
  undo,
} from "../src/tabs/transact";
import { markNonInvertible } from "../src/tabs/patch-ops";
import { isString } from "@jxsuite/schema/guards";

import type { JxMutableNode } from "@jxsuite/schema/types";
import type { Tab } from "../src/tabs/tab";

let tabCount = 0;

function makeTab(): Tab {
  tabCount += 1;
  return openTab({
    document: {
      children: [
        { style: { color: "red" }, tagName: "p", textContent: "one" },
        { tagName: "span", textContent: "two" },
        { children: [{ tagName: "em", textContent: "deep" }], tagName: "div" },
      ],
      tagName: "div",
    },
    id: `history-test-${tabCount}`,
  });
}

/** The root's first child, raw. Every document in this file opens on an element there. */
function firstChild(tab: Tab): JxMutableNode {
  const [first] = childList(toRaw(tab.doc.document));
  if (first === undefined || isString(first)) {
    throw new Error("the root's first child should be an element");
  }
  return first;
}

function docJson(tab: Tab): string {
  return JSON.stringify(jsonClone(toRaw(tab.doc.document)));
}

afterEach(() => {
  closeAllTabs();
});

describe("coalescing a typing run", () => {
  const typeInto = (tab: Tab, text: string, key: string | null) =>
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", text), {
      coalesceKey: key,
    });

  test("successive commits in one run become a single undo step", () => {
    // Typing commits on every pause. Without coalescing, ⌘Z would walk back through the prose one
    // Pause at a time, and a minute of writing would evict every structural edit from the ring.
    const tab = makeTab();
    const before = docJson(tab);
    const depth = tab.history.snapshots.length;

    typeInto(tab, "o", "run:1");
    typeInto(tab, "on", "run:1");
    typeInto(tab, "one more", "run:1");

    expect(tab.history.snapshots.length).toBe(depth + 1);
    undo(tab);
    expect(docJson(tab)).toBe(before);
  });

  test("redo replays the whole run", () => {
    const tab = makeTab();
    typeInto(tab, "a", "run:1");
    typeInto(tab, "ab", "run:1");
    const after = docJson(tab);

    undo(tab);
    redo(tab);
    expect(docJson(tab)).toBe(after);
  });

  test("a different run does NOT fold in — returning to a block is a separate step", () => {
    const tab = makeTab();
    const depth = tab.history.snapshots.length;
    typeInto(tab, "first visit", "run:1");
    typeInto(tab, "second visit", "run:2");
    expect(tab.history.snapshots.length).toBe(depth + 2);

    undo(tab);
    expect(firstChild(tab).textContent).toBe("first visit");
  });

  test("an unrelated edit between runs breaks the run", () => {
    const tab = makeTab();
    const depth = tab.history.snapshots.length;
    typeInto(tab, "typed", "run:1");
    // A structural edit lands with no coalesce key…
    transactDoc(tab, (t) => mutateInsertNode(t, [], 0, { tagName: "hr" }));
    // …so the next text commit cannot fold into the entry before it.
    typeInto(tab, "typed again", "run:1");
    expect(tab.history.snapshots.length).toBe(depth + 3);
  });

  test("commits with no coalesce key each push their own entry (the default)", () => {
    const tab = makeTab();
    const depth = tab.history.snapshots.length;
    typeInto(tab, "a", null);
    typeInto(tab, "b", null);
    expect(tab.history.snapshots.length).toBe(depth + 2);
  });

  test("a run that changes the block's SHAPE still undoes cleanly", () => {
    // The regression this guards: keeping only the run's FIRST inverse covers only the keys that
    // Commit touched. A later commit that turns a plain block rich clears `textContent` and writes
    // `children` — and undo left the node holding BOTH keys at once, an invalid shape.
    const tab = makeTab();
    typeInto(tab, "one edited", "shape:1");
    transactDoc(
      tab,
      (t) => {
        mutateUpdateProperty(t, ["children", 0], "textContent");
        mutateUpdateProperty(t, ["children", 0], "children", [
          "one ",
          { tagName: "strong", textContent: "bold" },
        ]);
      },
      { coalesceKey: "shape:1" },
    );

    undo(tab);
    const node = firstChild(tab);
    expect(node.textContent).toBe("one");
    expect(node.children).toBeUndefined();
  });

  test("a coalesced run still undoes to the state before the run, not mid-run", () => {
    const tab = makeTab();
    typeInto(tab, "step one", "run:9");
    const midRun = docJson(tab);
    typeInto(tab, "step two", "run:9");
    typeInto(tab, "step three", "run:9");

    undo(tab);
    // Not `midRun` — the whole run is one edit.
    expect(docJson(tab)).not.toBe(midRun);
    expect(firstChild(tab).textContent).toBe("one");
  });
});

/**
 * A REFUSED TRANSACTION IS NOT A TRANSACTION, and `transactDoc` is the only thing that knows.
 *
 * The collab gate blocks structural edits while anyone holds source-canonical — the lock holder
 * included, since the CRDT owns the text the tree is derived from. It returned `undefined` for that
 * refusal and `undefined` for a write that landed, so every caller downstream had to guess. They
 * all guessed "it worked".
 */
describe("a gate that refuses", () => {
  test("transactDoc says whether it wrote", () => {
    const tab = makeTab();
    expect(transactDoc(tab, (t) => mutateUpdateStyle(t, ["children", 0], "color", "blue"))).toBe(
      true,
    );

    setTransactGate(() => "source-canonical");
    try {
      const before = docJson(tab);
      expect(transactDoc(tab, (t) => mutateUpdateStyle(t, ["children", 0], "color", "green"))).toBe(
        false,
      );
      expect(docJson(tab)).toBe(before);
    } finally {
      setTransactGate(null);
    }

    // No tab is not a write either — the answer is about the document, not about the attempt.
    expect(transactDoc(null, () => {})).toBe(false);
  });

  test("transact forwards the answer", () => {
    const tab = makeTab();
    expect(transact(tab, (doc) => (doc.className = "yes"))).toBe(true);
    setTransactGate(() => "source-canonical");
    try {
      expect(transact(tab, (doc) => (doc.className = "no"))).toBe(false);
    } finally {
      setTransactGate(null);
    }
    expect(toRaw(tab.doc.document).className).toBe("yes");
  });

  /**
   * `"history"` is not `"remote"`, so a replay is refused exactly as a direct edit is — and undo
   * used to move its index anyway. The log then stopped describing the tree: the next redo replays
   * a forward op onto a state it was never the inverse of, and `doc.dirty` claims an edit nobody
   * made. Undo that cannot run does nothing, which is the only honest answer.
   */
  test("undo and redo leave the history index alone when the replay is refused", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "edited"));
    const afterEdit = docJson(tab);
    const indexAfterEdit = tab.history.index;
    tab.doc.dirty = false;

    setTransactGate(() => "source-canonical");
    try {
      undo(tab);
      expect(tab.history.index).toBe(indexAfterEdit);
      expect(docJson(tab)).toBe(afterEdit);
      expect(tab.doc.dirty).toBe(false);
    } finally {
      setTransactGate(null);
    }

    // And the log is intact: undo still works once the freeze lifts, and redo returns the edit.
    undo(tab);
    expect(firstChild(tab).textContent).toBe("one");
    const indexAfterUndo = tab.history.index;
    tab.doc.dirty = false;

    setTransactGate(() => "source-canonical");
    try {
      redo(tab);
      expect(tab.history.index).toBe(indexAfterUndo);
      expect(firstChild(tab).textContent).toBe("one");
      expect(tab.doc.dirty).toBe(false);
    } finally {
      setTransactGate(null);
    }

    redo(tab);
    expect(docJson(tab)).toBe(afterEdit);
  });
});

describe("patch-based history entries", () => {
  test("simple edits store ops instead of document snapshots", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateStyle(t, ["children", 0], "color", "blue"));
    const [, entry] = tab.history.snapshots;
    expect(entry!.document).toBeNull();
    expect(entry!.forwardOps).toHaveLength(1);
    expect(entry!.inverseOps).toHaveLength(1);
  });

  test("un-instrumented transactions store a full snapshot", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => {
      t.doc.document.className = "custom";
    });
    const [, entry] = tab.history.snapshots;
    expect(entry!.document).not.toBeNull();
    expect(entry!.forwardOps).toBeNull();
  });

  test("undo/redo round-trips a style edit surgically", () => {
    const tab = makeTab();
    const before = docJson(tab);
    transactDoc(tab, (t) => mutateUpdateStyle(t, ["children", 0], "color", "blue"));
    const after = docJson(tab);

    undo(tab);
    expect(docJson(tab)).toBe(before);
    expect(tab.history.index).toBe(0);
    redo(tab);
    expect(docJson(tab)).toBe(after);
    expect(tab.history.index).toBe(1);
  });

  test("undo of a compound transaction reverses ops in reverse order", () => {
    const tab = makeTab();
    const before = docJson(tab);
    transactDoc(tab, (t) => {
      mutateUpdateProperty(t, ["children", 0], "textContent", "edited");
      mutateInsertNode(t, [], 1, { tagName: "h1", textContent: "title" });
      mutateRemoveNode(t, ["children", 2]);
    });
    const after = docJson(tab);

    undo(tab);
    expect(docJson(tab)).toBe(before);
    redo(tab);
    expect(docJson(tab)).toBe(after);
  });

  test("undo of a move into a later sibling container (prefix-interacting paths)", () => {
    const tab = makeTab();
    const before = docJson(tab);
    // Move p (root index 0) into the div, whose path shifts from ["children",2] to
    // ["children",1] once p is removed — the inverse op must use post-move coordinates.
    transactDoc(tab, (t) => mutateMoveNode(t, ["children", 0], ["children", 2], 0));
    const after = docJson(tab);

    undo(tab);
    expect(docJson(tab)).toBe(before);
    redo(tab);
    expect(docJson(tab)).toBe(after);
  });

  test("undo of a move out of a nested container to an earlier root index", () => {
    const tab = makeTab();
    const before = docJson(tab);
    // Move em out of the div to root index 0 — the div's own path shifts +1 on insertion.
    transactDoc(tab, (t) => mutateMoveNode(t, ["children", 2, "children", 0], [], 0));
    const after = docJson(tab);

    undo(tab);
    expect(docJson(tab)).toBe(before);
    redo(tab);
    expect(docJson(tab)).toBe(after);
  });

  test("legacy flag forces snapshot-per-edit", () => {
    localStorage.setItem("jx-legacy-history", "1");
    try {
      const tab = makeTab();
      const before = docJson(tab);
      transactDoc(tab, (t) => mutateUpdateStyle(t, ["children", 0], "color", "blue"));
      expect(tab!.history.snapshots[1]!.document).not.toBeNull();
      undo(tab);
      expect(docJson(tab)).toBe(before);
    } finally {
      localStorage.removeItem("jx-legacy-history");
    }
  });
});

describe("randomized undo/redo equivalence", () => {
  // Deterministic Park–Miller PRNG so failures are reproducible
  function prng(seed: number) {
    let a = seed % 2_147_483_647 || 1;
    return () => {
      a = (a * 16_807) % 2_147_483_647;
      return a / 2_147_483_647;
    };
  }

  function randomEdit(tab: Tab, rand: () => number) {
    const n = childList(toRaw(tab.doc.document)).length;
    const pick = Math.floor(rand() * 8);
    switch (pick) {
      case 0: {
        const i = Math.floor(rand() * (n + 1));
        transactDoc(tab, (t) =>
          mutateInsertNode(t, [], i, { tagName: "p", textContent: `n${Math.floor(rand() * 100)}` }),
        );
        return;
      }
      case 1: {
        if (n <= 1) {
          return;
        }
        const i = Math.floor(rand() * n);
        transactDoc(tab, (t) => mutateRemoveNode(t, ["children", i]));
        return;
      }
      case 2: {
        if (n === 0) {
          return;
        }
        const from = Math.floor(rand() * n);
        const to = Math.floor(rand() * (n + 1));
        transactDoc(tab, (t) => mutateMoveNode(t, ["children", from], [], to));
        return;
      }
      case 3: {
        if (n === 0) {
          return;
        }
        const i = Math.floor(rand() * n);
        transactDoc(tab, (t) =>
          mutateUpdateStyle(t, ["children", i], "margin", `${Math.floor(rand() * 40)}px`),
        );
        return;
      }
      case 4: {
        if (n === 0) {
          return;
        }
        const i = Math.floor(rand() * n);
        transactDoc(tab, (t) =>
          mutateUpdateProperty(t, ["children", i], "textContent", `t${Math.floor(rand() * 100)}`),
        );
        return;
      }
      case 5: {
        if (n === 0) {
          return;
        }
        const i = Math.floor(rand() * n);
        transactDoc(tab, (t) => mutateDuplicateNode(t, ["children", i]));
        return;
      }
      case 7: {
        // A shuffled-key copy with one child changed, so every seed crosses checkpoints with it.
        const copy = jsonClone(toRaw(tab.doc.document));
        const shuffled: JxMutableNode = {};
        for (const [key, value] of Object.entries(copy).toReversed()) {
          Object.assign(shuffled, { [key]: value });
        }
        const kids = childList(shuffled);
        if (kids.length > 0 && !isString(kids[0])) {
          kids[0]!.textContent = `r${Math.floor(rand() * 100)}`;
        }
        transactDoc(tab, (t) => mutateReplaceDocument(t, shuffled));
        return;
      }
      default: {
        if (n === 0) {
          return;
        }
        const i = Math.floor(rand() * n);
        if (rand() < 0.5) {
          transactDoc(tab, (t) => mutateWrapNode(t, ["children", i], "section"));
        } else {
          transactDoc(tab, (t) =>
            mutateUpdateAttribute(t, ["children", i], "title", `a${Math.floor(rand() * 100)}`),
          );
        }
      }
    }
  }

  for (const seed of [1, 42, 1337]) {
    test(`seed ${seed}: undo-all equals initial, redo-all equals final (40 edits, spans checkpoints)`, () => {
      const tab = makeTab();
      const rand = prng(seed);
      const states = [docJson(tab)];

      for (let i = 0; i < 40; i++) {
        randomEdit(tab, rand);
        // Guarded edits may not have produced a transaction — only record real history entries
        if (tab.history.index === states.length) {
          states.push(docJson(tab));
        }
      }
      expect(tab.history.index).toBe(tab.history.snapshots.length - 1);
      expect(states.length).toBe(tab.history.snapshots.length);

      // Walk all the way back, checking every intermediate state
      for (let i = tab.history.index; i > 0; i--) {
        undo(tab);
        expect(docJson(tab)).toBe(states[i - 1]!);
      }
      expect(tab.history.index).toBe(0);

      // And all the way forward again
      for (let i = 1; i < tab.history.snapshots.length; i++) {
        redo(tab);
        expect(docJson(tab)).toBe(states[i]!);
      }
    });
  }

  test("history truncation past the limit keeps states recoverable", () => {
    const tab = makeTab();
    const rand = prng(7);
    for (let i = 0; i < 120; i++) {
      randomEdit(tab, rand);
    }
    expect(tab.history.snapshots.length).toBeLessThanOrEqual(100);
    const finalState = docJson(tab);

    while (tab.history.index > 0) {
      undo(tab);
    }
    while (tab.history.index < tab.history.snapshots.length - 1) {
      redo(tab);
    }
    expect(docJson(tab)).toBe(finalState);
  });
});

describe("an entry that changes nothing", () => {
  test("writing back the value a key holds pushes no entry", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "again"));
    expect(tab.history.snapshots).toHaveLength(2);
    tab.doc.dirty = false;
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "again"));
    expect(tab.history.snapshots).toHaveLength(2);
    expect(tab.doc.dirty).toBe(true);
  });

  test("a frontmatter write that changes nothing pushes no entry", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateFrontmatter(t, "title", "Same"));
    expect(tab.history.snapshots).toHaveLength(2);
    transactDoc(tab, (t) => mutateUpdateFrontmatter(t, "title", "Same"));
    expect(tab.history.snapshots).toHaveLength(2);
  });

  test("reordering an object's keys is a change", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateReplaceStyle(t, ["children", 0], { a: "1", b: "2" }));
    transactDoc(tab, (t) => mutateReplaceStyle(t, ["children", 0], { b: "2", a: "1" }));
    expect(tab.history.snapshots).toHaveLength(3);
  });

  test("a transaction that is not a set-key counts as a change", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateInsertNode(t, [], 0, { tagName: "b" }));
    expect(tab.history.snapshots).toHaveLength(2);
  });

  test("a write that cannot be inverted still pushes an entry", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => {
      mutateUpdateProperty(t, ["children", 0], "textContent", "same");
      markNonInvertible();
      mutateUpdateProperty(t, ["children", 0], "textContent", "same");
    });
    expect(tab.history.snapshots).toHaveLength(2);
  });

  test("an unrecorded write still pushes a checkpoint", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => {
      t.doc.document.className = "x";
    });
    expect(tab.history.snapshots).toHaveLength(2);
    expect(tab.history.snapshots[1]!.document).not.toBeNull();
  });
});

describe("a reload re-bases the history", () => {
  test("reloadDocument leaves one clean checkpoint", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "edit"));
    reloadDocument(tab, { tagName: "main" }, { title: "T" });
    expect(tab.history.snapshots).toHaveLength(1);
    expect(tab.history.index).toBe(0);
    expect(tab.history.snapshots[0]!.document).not.toBeNull();
    expect(tab.doc.dirty).toBe(false);
    expect(tab.doc.content.frontmatter).toEqual({ title: "T" });
  });

  test("a reload without frontmatter keeps the tab's own", () => {
    const tab = makeTab();
    tab.doc.content.frontmatter = { title: "keep" };
    reloadDocument(tab, { tagName: "main" });
    expect(tab.doc.content.frontmatter).toEqual({ title: "keep" });
  });

  test("undo after a reload never writes into the reloaded tree", () => {
    const tab = makeTab();
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "edit"));
    reloadDocument(tab, { tagName: "main" });
    expect(canUndoTab(tab)).toBe(false);
    undo(tab);
    expect(docJson(tab)).toBe('{"tagName":"main"}');
  });

  test("an edit after a reload undoes to the reloaded document", () => {
    const tab = makeTab();
    reloadDocument(tab, { children: [{ tagName: "p" }], tagName: "main" });
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "x"));
    undo(tab);
    expect(docJson(tab)).toBe('{"children":[{"tagName":"p"}],"tagName":"main"}');
  });

  test("rebaseHistory drops the open segment of an assistant lane", () => {
    const tab = makeTab();
    const actor = { id: "assistant", kind: "assistant", turnId: "t1" } as const;
    const lane = openBatchLane(actor);
    transactDoc(tab, (t) => mutateUpdateProperty(t, ["children", 0], "textContent", "a"), {
      actor,
    });
    rebaseHistory(tab);
    lane.close();
    expect(tab.history.snapshots).toHaveLength(1);
  });
});

describe("mutateReplaceDocument", () => {
  const next = (): JxMutableNode => ({
    children: [{ textContent: "two", tagName: "span" }],
    className: "z",
    tagName: "main",
  });

  test("one entry; undo and redo restore each side byte for byte", () => {
    const tab = makeTab();
    const before = docJson(tab);
    transactDoc(tab, (t) => mutateReplaceDocument(t, next()));
    const after = docJson(tab);
    expect(after).toBe(JSON.stringify(next()));
    expect(tab.history.snapshots).toHaveLength(2);
    undo(tab);
    expect(docJson(tab)).toBe(before);
    redo(tab);
    expect(docJson(tab)).toBe(after);
  });

  test("frontmatter rides the same entry, verbatim", () => {
    const tab = makeTab();
    tab.doc.content.frontmatter = { author: "me", title: "Old" };
    transactDoc(tab, (t) =>
      mutateReplaceDocument(t, next(), { draft: false, summary: "", title: "New" }),
    );
    expect(JSON.stringify(tab.doc.content.frontmatter)).toBe(
      '{"draft":false,"summary":"","title":"New"}',
    );
    undo(tab);
    expect(JSON.stringify(tab.doc.content.frontmatter)).toBe('{"author":"me","title":"Old"}');
    redo(tab);
    expect(JSON.stringify(tab.doc.content.frontmatter)).toBe(
      '{"draft":false,"summary":"","title":"New"}',
    );
  });

  test("the debug consistency check stays silent across a replacement", () => {
    localStorage.setItem("jx-canvas-debug", "1");
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const tab = makeTab();
      transactDoc(tab, (t) => mutateReplaceDocument(t, next(), { title: "x" }));
      const replaced = docJson(tab);
      undo(tab);
      redo(tab);
      expect(docJson(tab)).toBe(replaced);
      expect(spy.mock.calls).toEqual([]);
    } finally {
      spy.mockRestore();
      localStorage.removeItem("jx-canvas-debug");
    }
  });
});

function canUndoTab(tab: Tab): boolean {
  return tab.history.index > 0;
}
