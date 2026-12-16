/**
 * A conversion rewrites a file and only then renames it. A co-edited tab on that file has to be out
 * of its room first, or the server's reset re-reads the old path while it holds the new format.
 */
import { installMockPlatform, resetStudioState } from "./harness";
import type { MockOutcome } from "./harness";
import { createMockCollabHub, HELLO_DOC, settleCollab } from "./collab-mock";
import { closeAllTabs, openTab } from "../src/workspace/workspace";
import { configureCollabReloader, resetCollabForTests } from "../src/collab/collab-session";
import { isCollabPath } from "../src/collab/collab-state";
import { applyConversion } from "../src/format/convert-file";
import { afterEach, describe, expect, test } from "bun:test";

const FROM = "pages/index.json";
const TO = "pages/index.jxn";

/** A co-edited tab on {@link FROM}, over a server that resets the room of a file it sees rewritten. */
async function opened(rename: MockOutcome, write: MockOutcome = "works") {
  const hub = createMockCollabHub();
  const reread: string[] = [];
  resetStudioState({ dirs: new Map(), projectConfig: {}, projectDirs: ["pages"] });
  const { platform } = installMockPlatform({ collab: hub.capability });
  platform.writeFile = (path: string) => {
    if (write === "fails") {
      return Promise.reject(new Error("read-only"));
    }
    hub.reset(path);
    return Promise.resolve();
  };
  platform.renameFile = (from: string, to: string) =>
    rename === "works"
      ? Promise.resolve({ from, ok: true, to })
      : Promise.reject(new Error("busy"));
  configureCollabReloader((path) => {
    reread.push(path);
    return Promise.resolve();
  });
  openTab({ document: structuredClone(HELLO_DOC), documentPath: FROM, id: FROM });
  await settleCollab();
  expect(isCollabPath(FROM)).toBe(true);
  return { hub, reread };
}

const plan = { blocker: null, lines: [], targetExt: "jxn", targetPath: TO, text: "div" };

afterEach(() => {
  closeAllTabs();
  resetCollabForTests();
});

describe("applyConversion over a co-edited tab", () => {
  test("does not re-read the old path while it holds the converted bytes", async () => {
    const { reread } = await opened("works");
    const outcome = await applyConversion(FROM, plan, "{}", true);
    expect(outcome.ok).toBe(true);
    await settleCollab();
    expect(reread).toEqual([]);
    expect(isCollabPath(FROM)).toBe(false);
  });

  test("joins the room again when the rename fails", async () => {
    const { reread } = await opened("fails");
    const outcome = await applyConversion(FROM, plan, "{}", true);
    expect(outcome.ok).toBe(false);
    await settleCollab();
    expect(reread).toEqual([]);
    expect(isCollabPath(FROM)).toBe(true);
  });

  test("joins the room again when the converted bytes cannot be written", async () => {
    await opened("works", "fails");
    const outcome = await applyConversion(FROM, plan, "{}", true);
    expect(outcome.ok).toBe(false);
    await settleCollab();
    expect(isCollabPath(FROM)).toBe(true);
  });
});
