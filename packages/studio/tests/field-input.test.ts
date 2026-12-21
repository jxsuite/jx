import "./with-dom.js";
import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  clearDraft,
  commitField,
  fieldCommits,
  getFieldValue,
  hasDraft,
  scheduleDraftCommit,
  setDraft,
} from "../src/ui/field-input";
import { INPUT_DEBOUNCE } from "../src/ui/timing";

describe("field-input draft store", () => {
  test("getFieldValue returns committed when no draft", () => {
    clearDraft("k1");
    expect(getFieldValue("k1", "committed")).toBe("committed");
    expect(hasDraft("k1")).toBe(false);
  });

  test("setDraft makes getFieldValue return the in-progress draft", () => {
    setDraft("k2", "typing");
    expect(getFieldValue("k2", "committed")).toBe("typing");
    expect(hasDraft("k2")).toBe(true);
    clearDraft("k2");
    expect(getFieldValue("k2", "committed")).toBe("committed");
  });

  test("commitField commits the latest draft and clears it", () => {
    let committed = "";
    setDraft("k3", "final");
    commitField("k3", (v) => (committed = v));
    expect(committed).toBe("final");
    expect(hasDraft("k3")).toBe(false);
    // After commit the field reflects the committed document value again.
    expect(getFieldValue("k3", "doc")).toBe("doc");
  });

  test("clearDraft discards without committing", () => {
    let calls = 0;
    setDraft("k4", "x");
    clearDraft("k4");
    commitField("k4", () => (calls += 1)); // No draft → nothing to commit
    expect(calls).toBe(0);
  });
});

describe("draft commit semantics", () => {
  test("debounced commit fires the latest draft after the delay, draft persists for live edit", async () => {
    const committed: string[] = [];
    setDraft("d1", "ab");
    scheduleDraftCommit("d1", 20, (v) => committed.push(v));
    setDraft("d1", "abc"); // Keep typing before the debounce fires
    scheduleDraftCommit("d1", 20, (v) => committed.push(v));
    expect(committed).toEqual([]); // Nothing committed synchronously
    await new Promise((r) => {
      setTimeout(r, 45);
    });
    expect(committed).toEqual(["abc"]); // Latest value only, never the earlier "ab"
    // Draft is kept after a debounced commit so the field stays controlled while focused.
    expect(getFieldValue("d1", "doc")).toBe("abc");
    clearDraft("d1");
  });

  test("a later scheduleDraftCommit cancels the earlier pending one", async () => {
    let calls = 0;
    setDraft("d2", "one");
    scheduleDraftCommit("d2", 15, () => (calls += 1));
    setDraft("d2", "two");
    scheduleDraftCommit("d2", 15, () => (calls += 1));
    await new Promise((r) => {
      setTimeout(r, 40);
    });
    expect(calls).toBe(1); // Only the latest timer fires
    clearDraft("d2");
  });

  test("commitField (blur/Enter) cancels a pending debounce and commits once", async () => {
    const committed: string[] = [];
    let calls = 0;
    setDraft("d3", "typed");
    scheduleDraftCommit("d3", 50, () => (calls += 1));
    commitField("d3", (v) => {
      committed.push(v);
      calls += 1;
    });
    expect(committed).toEqual(["typed"]);
    expect(hasDraft("d3")).toBe(false);
    await new Promise((r) => {
      setTimeout(r, 80);
    });
    expect(calls).toBe(1); // The debounce timer was cancelled by commitField
  });
});

describe("fieldCommits", () => {
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });

  test("edit writes the latest value once typing pauses", async () => {
    const writes: string[] = [];
    const typing = fieldCommits();
    typing.edit("a", "h", (v) => writes.push(v), 20);
    typing.edit("a", "hi", (v) => writes.push(v), 20);
    expect(writes).toEqual([]);
    await pause(60);
    expect(writes).toEqual(["hi"]);
  });

  test("edit defaults to INPUT_DEBOUNCE", () => {
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    /* SAFETY: the recorder answers the one `setTimeout(callback, delay)` shape `edit` makes. */
    spyOn(globalThis, "setTimeout").mockImplementation(((_cb: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return real(() => {}, 0);
    }) as typeof setTimeout);
    try {
      fieldCommits().edit("a", "x", () => {});
    } finally {
      mock.restore();
    }
    expect(delays).toEqual([INPUT_DEBOUNCE]);
  });

  test("commit cancels the pending edit and writes at once", async () => {
    const writes: string[] = [];
    const typing = fieldCommits();
    typing.edit("a", "h", (v) => writes.push(`edit:${v}`), 20);
    typing.commit("a", "hi", (v) => writes.push(`commit:${v}`));
    expect(writes).toEqual(["commit:hi"]);
    await pause(60);
    expect(writes).toEqual(["commit:hi"]);
  });

  test("a commit with nothing pending still writes", () => {
    const writes: string[] = [];
    fieldCommits().commit("a", "v", (v) => writes.push(v));
    expect(writes).toEqual(["v"]);
  });

  test("keys are independent", async () => {
    const writes: string[] = [];
    const typing = fieldCommits();
    typing.edit("a", "1", (v) => writes.push(`a${v}`), 20);
    typing.edit("b", "2", (v) => writes.push(`b${v}`), 20);
    typing.commit("a", "3", (v) => writes.push(`a${v}`));
    await pause(60);
    expect(writes).toEqual(["a3", "b2"]);
  });

  test("flush writes every pending edit now, in first-typed order", async () => {
    const writes: string[] = [];
    const typing = fieldCommits();
    typing.edit("a", "1", (v) => writes.push(`a${v}`), 20);
    typing.edit("b", "2", (v) => writes.push(`b${v}`), 20);
    typing.edit("a", "3", (v) => writes.push(`a${v}`), 20);
    typing.flush();
    expect(writes).toEqual(["a3", "b2"]);
    await pause(60);
    expect(writes).toEqual(["a3", "b2"]);
  });

  test("drop cancels every pending edit", async () => {
    const writes: string[] = [];
    const typing = fieldCommits();
    typing.edit("a", "1", (v) => writes.push(v), 20);
    typing.drop();
    await pause(60);
    expect(writes).toEqual([]);
  });
});
