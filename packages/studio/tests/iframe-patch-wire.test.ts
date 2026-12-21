/**
 * Cross-frame patch wire format (D5) — proves the parent posts VALUE-CARRYING forward ops across
 * the iframe boundary, not the path-only `JxPatchOp`s. The iframe has no access to the parent's
 * reactive document, so a path-only op would be unappliable there; the recorded `docOps[].forward`
 * carry the set value / inserted node so the iframe can fold them into its shadow doc. The host
 * bridge itself is mocked so we can capture exactly what `applyPatchBatch` hands off.
 */
import "./with-dom.js";
import { describe, expect, mock, test } from "bun:test";
import type { JxDocOp, TransactionRecord } from "../src/tabs/patch-ops";
import type { Tab } from "../src/tabs/tab";

/* Happy-dom starts at about:blank, whose origin is "null": no base a document's address resolves
   against. SAFETY: with-dom's GlobalRegistrator copies happy-dom's window members onto globalThis,
   `happyDOM` among them. */
const { happyDOM } = globalThis as typeof globalThis & {
  happyDOM: { setURL: (url: string) => void };
};
happyDOM.setURL("http://localhost:3000/");

/* Capture what the parent posts to the bridge instead of reaching a real (cross-origin) iframe host.

   There is no `gen` here any more, and its absence is the point: the generation a frame checks a
   patch against belongs to the STAGE that frame is mounted on, and `postPatchToHosts` deliberately
   spans stages, so it resolves one per host inside its own loop. The caller hands over the ops and
   the tab whose hosts may have them. */
let captured: { forwardOps: JxDocOp[]; tabId: string | null } | null = null;
/** How many ready hosts the fake bridge reports having fanned the patch out to. */
let readyHosts = 1;
void mock.module("../src/canvas/iframe-host", () => ({
  commitActiveEditSession: () => {},
  resumeCanvasCaret: () => false,
  requestTemplateEval: () => Promise.resolve(null),
  revealCanvasPath: () => Promise.resolve(null),
  flushCanvasEdits: () => Promise.resolve(),
  // The patcher's fields path (studio.md §22.5) imports it too; this suite posts no fields.
  postEntryStateToHosts: () => 0,
  postPatchToHosts: (forwardOps: JxDocOp[], tabId: string | null) => {
    captured = { forwardOps, tabId };
    return readyHosts;
  },
  setIframePatchEscalation: () => {},
}));

const { applyPatchBatch } = await import("../src/canvas/canvas-patcher");
const { canvasPerf, resetCanvasPerf } = await import("../src/canvas/canvas-perf");
const { documentBase } = await import("../src/canvas/canvas-origin");
const { closeAllTabs, openTab } = await import("../src/workspace/workspace");

/**
 * A tab some pane is actually SHOWING.
 *
 * `{} as Tab` used to be enough, because the patch was posted with "the canvas's" generation. It is
 * posted to every stage displaying the tab now (`surfacesShowingTab`), and a tab no pane holds has
 * no host to post to — which is the correct answer and the reason the cast stopped working. The
 * fixture has to put the tab somewhere.
 */
function showingTab(): Tab {
  closeAllTabs();
  return openTab({ document: { tagName: "div" }, documentPath: "/p/index.json", id: "wire-tab" });
}

describe("parent → iframe patch wire format", () => {
  test("posts value-carrying forward ops — the values cross, not just paths", () => {
    captured = null;
    const tab = showingTab();
    const record: TransactionRecord = {
      docOps: [
        {
          forward: { key: "style", op: "set-key", path: ["children", 0], value: { color: "blue" } },
          inverse: { key: "style", op: "set-key", path: ["children", 0], value: { color: "red" } },
        },
        {
          forward: {
            index: 1,
            node: { tagName: "b", textContent: "hi" },
            op: "insert-child",
            parentPath: [],
          },
          inverse: { index: 1, op: "remove-child", parentPath: [] },
        },
      ],
      fmOps: [],
      invertible: true,
      ops: [
        { op: "set-style", path: ["children", 0] },
        { index: 1, op: "insert", parentPath: [] },
      ],
    };

    applyPatchBatch(tab, record.ops, record);

    expect(captured).not.toBeNull();
    // The bridge receives the forward (value-carrying) ops, NOT the path-only `record.ops`.
    expect(captured!.forwardOps).toEqual([
      { key: "style", op: "set-key", path: ["children", 0], value: { color: "blue" } },
      { index: 1, node: { tagName: "b", textContent: "hi" }, op: "insert-child", parentPath: [] },
    ]);
    // Concretely: a path-only consumer could not reconstruct these — the set value and inserted node
    // Are present on the wire.
    const [setOp, insertOp] = captured!.forwardOps;
    expect(setOp).toHaveProperty("value", { color: "blue" });
    expect(insertOp).toHaveProperty("node", { tagName: "b", textContent: "hi" });
    // Addressed by TAB, not by generation: every host rendering this document gets it, each
    // Checking it against its own stage's number.
    expect(captured!.tabId).toBe(tab.id);
  });

  test("posts an empty op list when the transaction recorded no docOps", () => {
    captured = null;
    applyPatchBatch(showingTab(), [{ op: "set-text", path: ["children", 0] }], {
      docOps: [],
      fmOps: [],
      invertible: true,
      ops: [{ op: "set-text", path: ["children", 0] }],
    });
    expect(captured!.forwardOps).toEqual([]);
  });

  test("a patch counts once however many artboards it reaches", () => {
    // `patchedOps` versus `escalations` is how much of a session avoided a render at all, so it
    // Must count MUTATIONS. Counting the fan-out would make a six-breakpoint canvas look six times
    // Busier than a single-artboard one for exactly the same edit.
    resetCanvasPerf();
    const tab = showingTab();
    const batch = (): [Tab, TransactionRecord["ops"], TransactionRecord] => [
      tab,
      [{ op: "set-text", path: ["children", 0] }],
      {
        docOps: [
          {
            forward: { key: "textContent", op: "set-key", path: ["children", 0], value: "X" },
            inverse: { key: "textContent", op: "set-key", path: ["children", 0], value: "y" },
          },
        ],
        fmOps: [],
        invertible: true,
        ops: [{ op: "set-text", path: ["children", 0] }],
      },
    ];

    readyHosts = 1;
    applyPatchBatch(...batch());
    expect(canvasPerf.patchedOps).toBe(1);

    readyHosts = 6;
    applyPatchBatch(...batch());
    expect(canvasPerf.patchedOps).toBe(2);

    // No host could take it: the batch escalates, and nothing is recorded as patched.
    readyHosts = 0;
    expect(() => applyPatchBatch(...batch())).toThrow(/no-ready-iframe-host/);
    expect(canvasPerf.patchedOps).toBe(2);
    readyHosts = 1;
  });
});

describe("a document's own script and the patch wire (`spec.md` §23.2)", () => {
  /** A tab some pane shows, whose first root child is its client module script. */
  function scriptedTab(): Tab {
    closeAllTabs();
    return openTab({
      document: {
        children: [
          { attributes: { type: "module" }, tagName: "script", textContent: "export {};" },
          { tagName: "p", textContent: "hi" },
        ],
        tagName: "div",
      },
      documentPath: "/p/index.json",
      id: "wire-script-tab",
    });
  }

  /** A transaction that wrote the module script's text, alone or beside `more`. */
  function scriptEdit(more: TransactionRecord["docOps"] = []): TransactionRecord {
    return {
      docOps: [
        {
          forward: {
            key: "textContent",
            op: "set-key",
            path: ["children", 0],
            value: "export const a = 1;",
          },
          inverse: {
            key: "textContent",
            op: "set-key",
            path: ["children", 0],
            value: "export {};",
          },
        },
        ...more,
      ],
      fmOps: [],
      invertible: true,
      ops: [{ isEvent: false, key: "textContent", op: "set-prop", path: ["children", 0] }],
    };
  }

  test("typing a script posts nothing: the canvas draws it as its document was last saved", () => {
    captured = null;
    resetCanvasPerf();
    readyHosts = 0;
    const record = scriptEdit();

    // No host is asked, so no missing host can escalate the edit into a render either.
    expect(() => applyPatchBatch(scriptedTab(), record.ops, record)).not.toThrow();

    expect(captured).toBeNull();
    expect(canvasPerf.patchedOps).toBe(0);
    readyHosts = 1;
  });

  test("the script's text never rides along with the rest of a transaction", () => {
    captured = null;
    const record = scriptEdit([
      {
        forward: { key: "title", op: "set-key", path: ["children", 1], value: "new" },
        inverse: { key: "title", op: "set-key", path: ["children", 1], value: "old" },
      },
    ]);

    applyPatchBatch(scriptedTab(), record.ops, record);

    expect(captured!.forwardOps).toEqual([
      { key: "title", op: "set-key", path: ["children", 1], value: "new" },
    ]);
  });

  test("the text of any node but a module script is an ordinary property", () => {
    captured = null;
    const forward: JxDocOp = {
      key: "textContent",
      op: "set-key",
      path: ["children", 1],
      value: "x",
    };
    applyPatchBatch(
      scriptedTab(),
      [{ key: "textContent", op: "set-prop", path: ["children", 1] }],
      {
        docOps: [{ forward, inverse: { ...forward, value: undefined } }],
        fmOps: [],
        invertible: true,
        ops: [{ key: "textContent", op: "set-prop", path: ["children", 1] }],
      },
    );
    expect(captured!.forwardOps).toEqual([forward]);
  });

  test("a node inserted with an entry reading the script names the document's module", () => {
    captured = null;
    const tab = showingTab();
    const node = {
      state: { greet: { $export: "greet", $prototype: "Function", $src: "#client" } },
      tagName: "x-card",
    };
    applyPatchBatch(tab, [{ index: 0, op: "insert", parentPath: [] }], {
      docOps: [
        {
          forward: { index: 0, node, op: "insert-child", parentPath: [] },
          inverse: { index: 0, op: "remove-child", parentPath: [] },
        },
      ],
      fmOps: [],
      invertible: true,
      ops: [{ index: 0, op: "insert", parentPath: [] }],
    });

    const [insert] = captured!.forwardOps;
    const address = new URL("/p/index.json", documentBase()).href;
    expect(insert).toHaveProperty("node.state.greet.$src", `jx-script:${address}#client`);
    // The recorded op is history's, and still says what the author wrote.
    expect(node.state.greet.$src).toBe("#client");
  });
});
