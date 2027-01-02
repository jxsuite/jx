import { flush, installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import type { NotifyCall } from "./notify-mock";
import { activities, resetActivities } from "../src/panels/activity-panel";
import { activeTab, closeAllTabs, openTab } from "../src/workspace/workspace";
import {
  canRedo,
  canUndo,
  openBatchLane,
  redo,
  setHistoryDelegate,
  transactDoc,
  undo,
} from "../src/tabs/transact";
import { fileTurn, restoreTurn } from "../src/services/ai-writes";
import type { GridController } from "../src/grid/grid-controller";
import type {
  CommitResult,
  GridCellValue,
  GridEditBatch,
  GridRow,
  GridSource,
} from "../src/grid/grid-source";
import { reportForeignChange } from "../src/project-state/foreign";

const confirmCalls: string[] = [];
let confirmResult = true;
const calls: NotifyCall[] = [];
/** The sentences recorded so far, in order. */
const statusCalls: string[] = [];
let progressOpens = 0;

void mock.module("../src/ui/layers.js", () => ({
  showAlertDialog: async () => {},
  /* Converted surfaces mount themselves into a layer, so they import `layerHost` from
     here — a mock without it fails the whole file at import time. */
  layerHost: () => document.body,
  showConfirmDialog: async (headline: string) => {
    confirmCalls.push(headline);
    return confirmResult;
  },
}));
void mock.module("../src/ui/progress-modal.js", () => ({
  showProgressModal: () => {
    progressOpens += 1;
    return { done: () => {}, fail: () => {}, setStatus: () => {} };
  },
}));
// `notify` is NOT mocked: it is a reactive store with no I/O, so the honest assertion is what the
// Controller actually recorded, in the tier it recorded it in.
void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => {
    calls.push(call);
    statusCalls.push(call.message);
  }),
);

const {
  createGridController,
  getGridController,
  ROW_KEY_FIELD,
  SAVE_ACTIVITY_DELAY_MS,
  setGridSavedListener,
} = await import("../src/grid/grid-controller");

interface StubOptions {
  commit?: (batch: GridEditBatch) => Promise<CommitResult> | CommitResult;
  backingPaths?: Map<string, string>;
}

function stubSource(opts: StubOptions = {}): GridSource & { commits: GridEditBatch[] } {
  const commits: GridEditBatch[] = [];
  // Stateful: the default commit applies the batch, so post-save reloads return saved values.
  let data: GridRow[] = [
    { cells: { count: 1, title: "One" }, key: "a" },
    { cells: { count: 2, title: "Two" }, key: "b" },
  ];
  const source: GridSource & { commits: GridEditBatch[] } = {
    capabilities: { delete: true, insert: true, remotePaging: false, remoteSort: false },
    columns: async () => [
      { editable: true, field: "title", kind: "string", required: true, title: "Title" },
      { editable: true, field: "count", kind: "number", title: "Count" },
    ],
    async commit(batch) {
      commits.push(batch);
      if (opts.commit) {
        return opts.commit(batch);
      }
      for (const cell of batch.cells) {
        const row = data.find((r) => r.key === cell.rowKey);
        if (row) {
          row.cells[cell.field] = cell.value;
        }
      }
      for (const insert of batch.inserts) {
        data.push({ cells: { ...insert.cells }, key: `real-${insert.tempKey}` });
      }
      data = data.filter((row) => !batch.deletes.some((d) => d.rowKey === row.key));
      return {
        cells: batch.cells.map((c) => ({ field: c.field, ok: true, rowKey: c.rowKey })),
        deletes: batch.deletes.map((d) => ({ ok: true, rowKey: d.rowKey })),
        inserts: batch.inserts.map((i) => ({
          newKey: `real-${i.tempKey}`,
          ok: true,
          tempKey: i.tempKey,
        })),
      };
    },
    commits,
    id: "grid://collection/test",
    label: "test",
    rows: async () => ({
      rows: data.map((row) => ({ cells: { ...row.cells }, key: row.key })),
      total: data.length,
    }),
  };
  const { backingPaths } = opts;
  if (backingPaths) {
    source.backingPaths = () => backingPaths;
  }
  return source;
}

function openGridTab(id = "grid://collection/test") {
  return openTab({
    capabilities: { modes: ["grid"] },
    document: { tagName: "div" },
    documentPath: null,
    id,
  });
}

beforeEach(() => {
  resetStudioState();
  closeAllTabs();
  confirmCalls.length = 0;
  statusCalls.length = 0;
  calls.length = 0;
  resetActivities();
  confirmResult = true;
  progressOpens = 0;
});

describe("createGridController", () => {
  test("registers in the tab registry and unregisters on tab close", () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    expect(getGridController(tab)).toBe(controller);
    closeAllTabs();
    expect(getGridController(tab)).toBeNull();
  });

  test("load populates columns/rows; a failing source lands in state.error", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    expect(controller.state.columns.map((c) => c.field)).toEqual(["title", "count"]);
    expect(controller.state.total).toBe(2);
    expect(controller.state.loading).toBeFalse();

    const bad = stubSource();
    bad.rows = async () => {
      throw new Error("nope");
    };
    const tab2 = openGridTab("grid://collection/bad");
    const controller2 = createGridController(tab2, bad);
    await controller2.load();
    expect(controller2.state.error).toContain("nope");
  });

  test("an effect that reads the new rows reads their cells too, in the same run", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    const { effect } = await import("../src/reactivity");
    const seen: GridCellValue[] = [];
    // What a record's entry form does: key from the rows, value through the baseline.
    const stop = effect(() => {
      const key = controller.state.rows[0]?.key;
      if (key !== undefined) {
        seen.push(controller.buffer.effectiveValue(key, "title"));
      }
    });
    await controller.load();
    await flush();
    stop();
    expect(seen).toContain("One");
    expect(seen).not.toContain(null);
  });

  test("buffer dirtiness mirrors onto tab.doc.dirty", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    await flush();
    expect(tab.doc.dirty).toBeFalse();

    controller.buffer.setCell("a", "title", "Edited");
    await flush();
    expect(tab.doc.dirty).toBeTrue();

    controller.buffer.undo();
    await flush();
    expect(tab.doc.dirty).toBeFalse();
  });

  test("undo/redo route through the tab HistoryDelegate", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    expect(canUndo(tab)).toBeFalse();

    controller.buffer.setCell("a", "title", "Edited");
    expect(canUndo(tab)).toBeTrue();
    undo(tab);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("One");
    expect(canRedo(tab)).toBeTrue();
    redo(tab);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("Edited");
  });

  /* The toolbar and the keyboard ask about `activeTab`, the reactive face of the tab that was
     opened, so a grid's history has to answer to both. */
  test("undo reaches the grid's history through the active tab", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    controller.buffer.setCell("a", "title", "Edited");
    const active = activeTab.value!;
    expect(canUndo(active)).toBeTrue();
    undo(active);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("One");
  });

  /* A CSV file tab also has a live collaboration session, which registers its own history for the
     source text. In grid mode the cells are what is being edited. */
  test("in grid mode the grid's history wins over the document's", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    const documentUndo = mock(() => {});
    setHistoryDelegate(tab, {
      canRedo: () => false,
      canUndo: () => false,
      redo: () => {},
      undo: documentUndo,
    });
    controller.buffer.setCell("a", "title", "Edited");
    expect(canUndo(tab)).toBeTrue();
    undo(tab);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("One");
    expect(documentUndo).not.toHaveBeenCalled();

    // The record form over a row edits the same buffer.
    tab.session.ui.canvasMode = "entry";
    controller.buffer.setCell("a", "title", "Edited");
    undo(tab);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("One");

    // Back in the source text, the document's history answers again.
    tab.session.ui.canvasMode = "source";
    undo(tab);
    expect(documentUndo).toHaveBeenCalledTimes(1);
  });

  /* A CSV tab opens in grid mode. The assistant's turn there changes the document, and Restore
     must take that back rather than the cell someone is editing. */
  test("an assistant turn on a tab showing its grid still restores the document", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    controller.buffer.setCell("a", "title", "Edited");

    const actor = { id: "assistant:t", kind: "assistant", turnId: "t1" } as const;
    const lane = openBatchLane(actor);
    transactDoc(
      tab,
      (t) => {
        t.doc.document.tagName = "main";
      },
      { actor },
    );
    const [receipt] = lane.close();

    fileTurn(
      "m1",
      [{ disk: false, ok: true, path: "pages/a.json", tool: "set_property" }],
      [receipt!],
    );
    expect(restoreTurn("m1")).toEqual([tab]);
    expect(tab.doc.document.tagName).toBe("div");
    expect(controller.buffer.effectiveValue("a", "title")).toBe("Edited");
  });

  test("rowCount counts the rows effectiveRows emits, pending inserts included", async () => {
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    expect(controller.rowCount()).toBe(2);

    controller.buffer.insertRow({ title: "New" });
    expect(controller.rowCount()).toBe(3);
    expect(controller.effectiveRows()).toHaveLength(3);

    controller.buffer.undo();
    expect(controller.rowCount()).toBe(2);
  });

  test("effectiveRows overlays pending edits and appends pending inserts", async () => {
    installMockPlatform();
    const tab = openGridTab();
    const controller = createGridController(tab, stubSource());
    await controller.load();
    controller.buffer.setCell("a", "count", 9);
    const tempKey = controller.buffer.insertRow({ title: "New" });

    const rows = controller.effectiveRows();
    expect(rows).toHaveLength(3);
    expect(rows[0]![ROW_KEY_FIELD]).toBe("a");
    expect(rows[0]!.count).toBe(9);
    expect(rows[2]![ROW_KEY_FIELD]).toBe(tempKey);
    expect(rows[2]!.title).toBe("New");
    expect(rows[2]!.count).toBeNull();
  });
});

describe("save", () => {
  test("no pending changes is a friendly no-op", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    await controller.save();
    expect(statusCalls.at(-1)).toContain("No grid changes");
  });

  test("blocks on required violations and marks them as errors", async () => {
    installMockPlatform();
    const source = stubSource();
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.setCell("a", "title", null);
    const tempKey = controller.buffer.insertRow({ count: 1 });

    await controller.save();
    expect(source.commits).toHaveLength(0);
    expect(controller.buffer.cellState("a", "title")).toBe("error");
    expect(controller.buffer.cellError(tempKey, "title")).toBe("Required");
    expect(controller.buffer.cellError(tempKey, "count")).toBeNull();
    controller.buffer.setCell(tempKey, "title", "Named");
    expect(controller.buffer.cellError(tempKey, "title")).toBeNull();
    expect(statusCalls.at(-1)).toContain("Required cells");
  });

  test("asks before deleting rows and aborts on cancel", async () => {
    installMockPlatform();
    const source = stubSource();
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.deleteRow("a");

    confirmResult = false;
    await controller.save();
    expect(confirmCalls).toHaveLength(1);
    expect(source.commits).toHaveLength(0);
    expect(controller.buffer.rowState("a")).toBe("pending-delete");
  });

  test("commits, rebaselines saved cells, and reloads after structural changes", async () => {
    installMockPlatform();
    const source = stubSource();
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.setCell("a", "title", "Renamed");
    controller.buffer.insertRow({ count: 5, title: "Born" });
    controller.buffer.deleteRow("b");

    await controller.save();
    expect(source.commits).toHaveLength(1);
    expect(controller.buffer.isDirty()).toBeFalse();
    // Rebaselined: the committed value is now the baseline, so re-entering it stays clean.
    controller.buffer.setCell("a", "title", "Renamed");
    expect(controller.buffer.isDirty()).toBeFalse();
    expect(statusCalls.at(-1)).toContain("Saved 3 change(s)");
  });

  test("a save that wrote something tells the saved listener, so source control re-reads", async () => {
    installMockPlatform();
    const saved: unknown[] = [];
    setGridSavedListener((tab) => saved.push(tab));
    try {
      const tab = openGridTab();
      const controller = createGridController(tab, stubSource());
      await controller.load();
      controller.buffer.setCell("a", "title", "Renamed");
      await controller.save();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toBe(tab);

      // Nothing written, nobody told: a commit whose every row failed moved no file.
      const failing = createGridController(
        openGridTab(),
        stubSource({
          commit: (batch) => ({
            cells: batch.cells.map((c) => ({
              error: "locked",
              field: c.field,
              ok: false,
              rowKey: c.rowKey,
            })),
            deletes: [],
            inserts: [],
          }),
        }),
      );
      await failing.load();
      failing.buffer.setCell("a", "title", "X");
      await failing.save();
      expect(saved).toHaveLength(1);
    } finally {
      setGridSavedListener(() => {});
    }
  });

  test("partial failures stay pending with errors and report counts", async () => {
    installMockPlatform();
    const source = stubSource({
      commit: (batch) => ({
        cells: batch.cells.map((c, i) => ({
          error: i === 0 ? "locked" : undefined,
          field: c.field,
          ok: i !== 0,
          rowKey: c.rowKey,
        })),
        deletes: [],
        inserts: [],
      }),
    });
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.setCell("a", "title", "X");
    controller.buffer.setCell("b", "title", "Y");

    await controller.save();
    expect(controller.buffer.cellState("a", "title")).toBe("error");
    expect(controller.buffer.cellState("b", "title")).toBe("clean");
    expect(statusCalls.at(-1)).toContain("1 failed");
  });

  test("a save that goes through takes down the problem its failed attempt raised", async () => {
    installMockPlatform();
    const { problems } = await import("../src/services/notify");
    let refuse = true;
    const source = stubSource({
      commit: (batch) => ({
        cells: batch.cells.map((c) => ({ field: c.field, ok: !refuse, rowKey: c.rowKey })),
        deletes: [],
        inserts: [],
      }),
    });
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.setCell("a", "title", "X");
    await controller.save();
    // The mock records the report without storing it, so the standing problem is put there.
    problems.push({
      at: 0,
      id: "p",
      key: "grid.save",
      message: "x",
      severity: "error",
      tier: "problem",
    });

    refuse = false;
    await controller.save();
    expect(problems.filter((p) => p.key === "grid.save")).toEqual([]);
  });

  test("undoing the refused edit and saving takes its problem down", async () => {
    installMockPlatform();
    const { problems } = await import("../src/services/notify");
    const source = stubSource({
      commit: (batch) => ({
        cells: batch.cells.map((c) => ({ field: c.field, ok: false, rowKey: c.rowKey })),
        deletes: [],
        inserts: [],
      }),
    });
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    controller.buffer.setCell("a", "title", "X");
    await controller.save();
    problems.push({
      at: 0,
      id: "p",
      key: "grid.save",
      message: "x",
      severity: "error",
      tier: "problem",
    });

    controller.buffer.undo();
    await controller.save();
    expect(problems.filter((p) => p.key === "grid.save")).toEqual([]);
  });

  describe("a save that runs long", () => {
    /** A stand-in clock, typed as the global it replaces. */
    const stubSetTimeout = (
      stand: (callback: () => void, ms?: number) => ReturnType<typeof setTimeout>,
    ): typeof setTimeout =>
      /* SAFETY: the stand-in implements the one call shape the controller uses, a callback and a delay. */
      stand as typeof setTimeout;

    /** Make the activity timer fire at once. Returns the restore function. */
    const fireTimersNow = () => {
      const real = globalThis.setTimeout;
      globalThis.setTimeout = stubSetTimeout((fn, ms) => {
        if (ms === SAVE_ACTIVITY_DELAY_MS) {
          fn();
          return real(() => {}, 0);
        }
        return real(fn, ms);
      });
      return () => {
        globalThis.setTimeout = real;
      };
    };

    const sixInserts = (controller: GridController) => {
      controller.buffer.group(() => {
        for (let i = 0; i < 6; i++) {
          controller.buffer.insertRow({ title: `Row ${i}` });
        }
      });
    };

    test("a save still running after SAVE_ACTIVITY_DELAY_MS is a Data activity and opens no modal", async () => {
      installMockPlatform();
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const base = stubSource();
      const source = stubSource({
        commit: async (batch) => {
          await held;
          return {
            cells: [],
            deletes: [],
            inserts: batch.inserts.map((i) => ({ ok: true, tempKey: i.tempKey })),
          };
        },
      });
      void base;
      const controller = createGridController(openGridTab(), source);
      await controller.load();
      sixInserts(controller);
      const restore = fireTimersNow();
      const saving = controller.save();
      restore();
      await flush();
      expect(activities).toHaveLength(1);
      expect(activities[0]!.title).toBe("Save test");
      expect(activities[0]!.source).toBe("Data");
      expect(activities[0]!.state).toBe("running");
      expect(activities[0]!.steps[0]).toMatchObject({
        label: "Write 6 change(s)",
        state: "running",
      });
      expect(progressOpens).toBe(0);
      release!();
      await saving;
      expect(activities[0]!.state).toBe("done");
      expect(activities[0]!.status).toBe("Saved 6 change(s).");
      expect(calls.some((c) => c.message.startsWith("Saved"))).toBeFalse();
      // The structural commit reloaded rows after the write step.
      expect(activities[0]!.steps.map((s) => s.label)).toEqual([
        "Write 6 change(s)",
        "Reload rows",
      ]);
    });

    test("a fast save opens no entry and toasts as before", async () => {
      installMockPlatform();
      const controller = createGridController(openGridTab(), stubSource());
      await controller.load();
      controller.buffer.setCell("a", "title", "X");
      await controller.save();
      expect(activities).toHaveLength(0);
      expect(statusCalls.at(-1)).toBe("Saved 1 change(s).");
    });

    test("a slow save that throws fails its entry into one keyed Problem", async () => {
      installMockPlatform();
      const source = stubSource({
        commit: () => {
          throw new Error("io");
        },
      });
      const controller = createGridController(openGridTab(), source);
      await controller.load();
      sixInserts(controller);
      const restore = fireTimersNow();
      try {
        await controller.save();
      } finally {
        restore();
      }
      expect(activities[0]!.state).toBe("failed");
      expect(activities[0]!.log).toEqual(["io"]);
      expect(controller.state.saving).toBeFalse();
      sixInserts(controller);
      expect(controller.buffer.isLocked()).toBeFalse();
    });

    test("a fast failure raises the same Problem without an entry", async () => {
      installMockPlatform();
      const source = stubSource({
        commit: () => {
          throw new Error("io");
        },
      });
      const controller = createGridController(openGridTab(), source);
      await controller.load();
      controller.buffer.setCell("a", "title", "X");
      await controller.save();
      await controller.save();
      expect(activities).toHaveLength(0);
      const errors = calls.filter((c) => c.severity === "error");
      expect(errors).toHaveLength(2);
      for (const call of errors) {
        expect(call.message).toBe("Could not save the grid.");
        expect(call.options).toMatchObject({
          action: "file.save",
          key: "grid.save",
          source: "Data",
        });
        expect(call.options.detail).toContain("io");
      }
    });

    test("a slow partial commit logs one line per refused change", async () => {
      installMockPlatform();
      const source = stubSource({
        commit: () => ({
          cells: [{ error: "locked", field: "title", ok: false, rowKey: "a" }],
          deletes: [{ ok: false, rowKey: "b" }],
          inserts: [{ ok: false, tempKey: "t" }],
        }),
      });
      const controller = createGridController(openGridTab(), source);
      await controller.load();
      controller.buffer.setCell("a", "title", "X");
      controller.buffer.deleteRow("b");
      controller.buffer.insertRow({ title: "N" });
      const restore = fireTimersNow();
      try {
        await controller.save();
      } finally {
        restore();
      }
      const lines = ["a · title: locked", "New row: Save failed", "b: Save failed"];
      expect(activities[0]!.state).toBe("failed");
      expect(activities[0]!.log).toEqual(lines);
      const error = calls.find((c) => c.severity === "error")!;
      expect(error.options.detail).toBe(lines.join("\n"));
      expect(error.options.key).toBe("grid.save");
    });

    test("the buffer is locked for exactly the span of the commit", async () => {
      installMockPlatform();
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let fail = false;
      const source = stubSource({
        commit: async (batch) => {
          await held;
          if (fail) {
            throw new Error("io");
          }
          return {
            cells: batch.cells.map((c) => ({ field: c.field, ok: true, rowKey: c.rowKey })),
            deletes: [],
            inserts: [],
          };
        },
      });
      const tab = openGridTab();
      const controller = createGridController(tab, source);
      await controller.load();
      controller.buffer.setCell("a", "title", "X");
      expect(canUndo(tab)).toBeTrue();
      const saving = controller.save();
      expect(controller.buffer.isLocked()).toBeTrue();
      controller.buffer.setCell("b", "title", "Y");
      expect(controller.buffer.cellState("b", "title")).toBe("clean");
      expect(controller.replaceAll("One", "Z")).toBe(0);
      expect(canUndo(tab)).toBeFalse();
      release!();
      await saving;
      expect(controller.buffer.isLocked()).toBeFalse();
      controller.buffer.setCell("b", "title", "Y");
      expect(controller.buffer.cellState("b", "title")).toBe("dirty");

      fail = true;
      await controller.save();
      expect(controller.buffer.isLocked()).toBeFalse();
      controller.buffer.setCell("a", "title", "Q");
      expect(controller.buffer.cellState("a", "title")).toBe("dirty");
    });
  });
});

describe("row actions and view binding", () => {
  test("deleteRows buffers as one undo group and syncs the view; empty is a no-op", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    let refreshes = 0;
    controller.bindView({ refreshData: () => (refreshes += 1) });

    controller.deleteRows([]);
    expect(refreshes).toBe(0);

    controller.deleteRows(["a", "b"]);
    expect(controller.buffer.rowState("a")).toBe("pending-delete");
    expect(controller.buffer.rowState("b")).toBe("pending-delete");
    expect(refreshes).toBe(1);

    controller.buffer.undo(); // One group covers both.
    expect(controller.buffer.isDirty()).toBeFalse();
  });

  test("addRow and discardRow sync the view", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    let refreshes = 0;
    controller.bindView({ refreshData: () => (refreshes += 1) });

    const tempKey = controller.addRow({ title: "X" });
    expect(refreshes).toBe(1);
    controller.discardRow(tempKey);
    expect(refreshes).toBe(2);
    expect(controller.buffer.isDirty()).toBeFalse();
  });

  test("closing the tab disposes the source", async () => {
    installMockPlatform();
    let disposed = 0;
    const source = stubSource();
    source.dispose = () => {
      disposed += 1;
    };
    createGridController(openGridTab(), source);
    closeAllTabs();
    expect(disposed).toBe(1);
  });
});

describe("replaceAll", () => {
  test("replaces across editable text cells (existing + pending inserts) as one undo group", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    let refreshes = 0;
    controller.bindView({ refreshData: () => (refreshes += 1) });
    const tempKey = controller.addRow({ title: "One more" });

    const changed = controller.replaceAll("One", "Uno");
    expect(changed).toBe(2);
    expect(controller.buffer.effectiveValue("a", "title")).toBe("Uno");
    expect(controller.buffer.effectiveValue(tempKey, "title")).toBe("Uno more");
    expect(refreshes).toBeGreaterThanOrEqual(2);

    controller.buffer.undo(); // One group reverts both replacements.
    expect(controller.buffer.effectiveValue("a", "title")).toBe("One");
    expect(controller.buffer.effectiveValue(tempKey, "title")).toBe("One more");
  });

  test("skips pending-delete rows, non-text columns, and empty finds", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    controller.buffer.deleteRow("a");
    expect(controller.replaceAll("", "x")).toBe(0);
    expect(controller.replaceAll("One", "Uno")).toBe(0); // Row "a" is pending-delete.
    expect(controller.replaceAll("2", "9")).toBe(0); // Count is a number column.
  });
});

describe("refresh and fs staleness", () => {
  test("refresh with pending edits asks first; cancel keeps the buffer", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), stubSource());
    await controller.load();
    controller.buffer.setCell("a", "title", "Edited");

    confirmResult = false;
    await controller.refresh();
    expect(confirmCalls).toHaveLength(1);
    expect(controller.buffer.isDirty()).toBeTrue();

    confirmResult = true;
    await controller.refresh();
    expect(controller.buffer.isDirty()).toBeFalse();
  });

  test("another writer's change to a backing path marks pending rows stale; clean grids reload", async () => {
    installMockPlatform();
    const source = stubSource({
      backingPaths: new Map([
        ["content/a.md", "a"],
        ["content/b.md", "b"],
      ]),
    });
    let rowCalls = 0;
    const baseRows = source.rows;
    source.rows = async (q) => {
      rowCalls += 1;
      return baseRows(q);
    };
    const controller = createGridController(openGridTab(), source);
    await controller.load();

    controller.buffer.setCell("b", "title", "Pending");
    reportForeignChange("content/a.md");
    expect(controller.buffer.rowState("a")).toBe("stale");
    expect(statusCalls.at(-1)).toContain("stale");

    // Unrelated paths are ignored.
    reportForeignChange("elsewhere.md");
    expect(controller.buffer.rowState("b")).toBe("dirty");

    // A clean grid reloads instead of marking stale.
    controller.buffer.reset();
    const rowCallsBefore = rowCalls;
    reportForeignChange("content/b.md");
    await flush();
    expect(rowCalls).toBeGreaterThan(rowCallsBefore);

    // A whole-file source names every row.
    const whole = createGridController(
      openGridTab(),
      stubSource({ backingPaths: new Map([["data.csv", "*"]]) }),
    );
    await whole.load();
    whole.buffer.setCell("a", "title", "Pending");
    reportForeignChange("data.csv");
    expect(whole.buffer.rowState("b")).toBe("stale");

    // Tab close unsubscribes: a later report reaches no closed grid.
    closeAllTabs();
    const after = rowCalls;
    reportForeignChange("content/b.md");
    await flush();
    expect(rowCalls).toBe(after);
  });
});

// ─── Row order: sort and grouping (the saved-view facets, site-architecture.md §7.2) ───

/** Four rows whose titles and counts disagree about order, plus a blank, plus a group column. */
function orderedSource(remoteSort = false): GridSource {
  const rows = [
    { cells: { count: 2, status: "draft", title: "Beta" }, key: "b" },
    { cells: { count: 1, status: "live", title: "Alpha" }, key: "a" },
    { cells: { count: 3, status: "draft", title: null }, key: "c" },
    { cells: { count: 0, status: "live", title: "Delta" }, key: "d" },
  ];
  return {
    capabilities: { delete: false, insert: true, remotePaging: false, remoteSort },
    columns: async () => [
      { editable: true, field: "title", kind: "string", title: "Title" },
      { editable: true, field: "count", kind: "number", title: "Count" },
      { editable: true, field: "status", kind: "string", title: "Status" },
    ],
    commit: async () => ({ cells: [], deletes: [], inserts: [] }),
    id: "grid://collection/ordered",
    label: "ordered",
    rows: async () => ({ rows: structuredClone(rows), total: rows.length }),
  };
}

const keysOf = (controller: GridController) =>
  controller.effectiveRows().map((row) => row[ROW_KEY_FIELD]);

describe("sort", () => {
  test("a local source is sorted here — the query is no longer silently ignored", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), orderedSource());
    await controller.load();
    expect(keysOf(controller)).toEqual(["b", "a", "c", "d"]);

    await controller.setSort({ dir: "asc", field: "title" });
    // Alpha, Beta, Delta — and the blank title last, in BOTH directions.
    expect(keysOf(controller)).toEqual(["a", "b", "d", "c"]);
    await controller.setSort({ dir: "desc", field: "title" });
    expect(keysOf(controller)).toEqual(["d", "b", "a", "c"]);

    await controller.setSort({ dir: "asc", field: "count" });
    expect(keysOf(controller)).toEqual(["d", "a", "b", "c"]);

    await controller.setSort(null);
    expect(controller.state.query.orderBy).toBeUndefined();
    expect(keysOf(controller)).toEqual(["b", "a", "c", "d"]);
  });

  test("sorting a local source does not re-read it", async () => {
    installMockPlatform();
    const source = orderedSource();
    let reads = 0;
    const { rows } = source;
    source.rows = async (query) => {
      reads += 1;
      return rows(query);
    };
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    expect(reads).toBe(1);
    await controller.setSort({ dir: "asc", field: "title" });
    expect(reads).toBe(1);
  });

  test("a remote-sorting source is asked again and its answer is left alone", async () => {
    installMockPlatform();
    const source = orderedSource(true);
    const queries: unknown[] = [];
    const { rows } = source;
    source.rows = async (query) => {
      queries.push(query);
      return rows(query);
    };
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    await controller.setSort({ dir: "desc", field: "title" });
    expect(queries.at(-1)).toEqual({ dir: "desc", orderBy: "title" });
    // Source order, unchanged: the backend answered the query and re-sorting would second-guess it.
    expect(keysOf(controller)).toEqual(["b", "a", "c", "d"]);
  });

  test("a pending insert stays at the bottom however the committed rows are sorted", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), orderedSource());
    await controller.load();
    const tempKey = controller.addRow({ title: "Aaa" });
    await controller.setSort({ dir: "asc", field: "title" });
    expect(keysOf(controller).at(-1)).toBe(tempKey);
  });

  test("an edited cell sorts by its edited value, not its baseline", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), orderedSource());
    await controller.load();
    controller.buffer.setCell("d", "title", "Aaa");
    await controller.setSort({ dir: "asc", field: "title" });
    expect(keysOf(controller)[0]).toBe("d");
  });

  test("a boolean column sorts false before true", async () => {
    installMockPlatform();
    const source = orderedSource();
    source.columns = async () => [{ editable: true, field: "flag", kind: "boolean", title: "F" }];
    source.rows = async () => ({
      rows: [
        { cells: { flag: true }, key: "t" },
        { cells: { flag: false }, key: "f" },
      ],
      total: 2,
    });
    const controller = createGridController(openGridTab(), source);
    await controller.load();
    await controller.setSort({ dir: "asc", field: "flag" });
    expect(keysOf(controller)).toEqual(["f", "t"]);
  });
});

describe("grouping", () => {
  test("groups are contiguous, in first-appearance order, and counted", async () => {
    installMockPlatform();
    const controller = createGridController(openGridTab(), orderedSource());
    await controller.load();
    expect(controller.groups()).toEqual([]);

    controller.setGrouping("status");
    expect(keysOf(controller)).toEqual(["b", "c", "a", "d"]);
    expect(controller.groups()).toEqual([
      { count: 2, value: "draft" },
      { count: 2, value: "live" },
    ]);

    // Sort runs first, so it orders rows WITHIN each group and, through first appearance, the
    // Groups themselves: count-0 "d" is live, so live now leads.
    await controller.setSort({ dir: "asc", field: "count" });
    expect(keysOf(controller)).toEqual(["d", "a", "b", "c"]);
    expect(controller.groups().map((group) => group.value)).toEqual(["live", "draft"]);

    controller.setGrouping(null);
    expect(controller.groups()).toEqual([]);
    expect(keysOf(controller)).toEqual(["d", "a", "b", "c"]);
  });
});
