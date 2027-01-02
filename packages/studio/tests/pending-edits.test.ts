import { describe, expect, test } from "bun:test";
import { deferEdit, flushPendingEdits } from "../src/ui/pending-edits";

describe("pending edits", () => {
  test("a flush writes what is waiting once, and a cancelled write never runs", async () => {
    const written: string[] = [];
    deferEdit(() => written.push("title"), 5);
    deferEdit(() => written.push("dropped"), 5).cancel();
    deferEdit(() => written.push("colour"), 5);
    flushPendingEdits();
    expect(written).toEqual(["title", "colour"]);
    await Bun.sleep(15);
    expect(written).toEqual(["title", "colour"]);
  });

  test("a write left alone runs after its pause", async () => {
    const written: string[] = [];
    deferEdit(() => written.push("later"), 5);
    await Bun.sleep(25);
    expect(written).toEqual(["later"]);
  });

  test("a write that arms another leaves the new one waiting", () => {
    const written: string[] = [];
    let second = { cancel: () => {} };
    deferEdit(() => {
      written.push("first");
      second = deferEdit(() => written.push("second"), 1000);
    }, 1000);
    flushPendingEdits();
    expect(written).toEqual(["first"]);
    second.cancel();
  });
});
