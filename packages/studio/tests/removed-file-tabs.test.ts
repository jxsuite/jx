import { installMockPlatform, resetStudioState } from "./harness";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { notifyModule } from "./notify-mock";
import { openTab, workspace } from "../src/workspace/workspace";
import { registerCollabPath, unregisterCollabPath } from "../src/collab/collab-state";

const statusMessages: string[] = [];
void mock.module("../src/services/notify.js", () =>
  notifyModule((call) => statusMessages.push(call.message)),
);

const { noteFileRemoved, reloadCleanTab, reloadFileInTab } = await import("../src/files/files");
const { closeTabOfRemovedFile, fileIsGone } = await import("../src/files/deleted-tabs");
const { noteBufferRead, noteDiskHash } = await import("../src/project-state/buffer");
const { whileLeaving } = await import("../src/files/based-writes");

function open(documentPath: string) {
  return openTab({ document: { children: [], tagName: "div" }, documentPath, id: documentPath });
}

const settle = () => Bun.sleep(20);

describe("a tab whose file another writer took away", () => {
  beforeEach(() => {
    resetStudioState();
    statusMessages.length = 0;
  });

  test("closes a clean tab and says why", async () => {
    installMockPlatform({}, { "pages/index.json": "{}" });
    open("pages/only-here.json");
    reloadCleanTab("pages/only-here.json");
    await settle();
    expect(workspace.tabs.has("pages/only-here.json")).toBe(false);
    expect(statusMessages).toContain(
      "Closed pages/only-here.json: the file is no longer there. It was deleted, or this branch does not have it.",
    );
  });

  test("keeps a tab with unsaved edits", async () => {
    installMockPlatform({}, {});
    const tab = open("pages/only-here.json");
    tab.doc.dirty = true;
    await reloadFileInTab("pages/only-here.json");
    expect(workspace.tabs.has("pages/only-here.json")).toBe(true);
    expect(tab.doc.dirty).toBe(true);
  });

  test("says an edited tab's file was removed, and that saving writes it again", async () => {
    // A host that serves the project state contract is what makes a tab keep a base hash.
    installMockPlatform(
      { subscribeProjectState: () => Promise.withResolvers<never>().promise },
      {},
    );
    const tab = open("pages/only-here.json");
    await noteBufferRead(tab, "{}", "pages/only-here.json");
    tab.doc.dirty = true;
    noteDiskHash(workspace.tabs.values(), "pages/only-here.json", null);
    expect(statusMessages).toContain(
      "only-here.json was removed from disk while it had unsaved edits. Saving writes it again.",
    );
  });

  test("keeps, and names, a tab whose unsaved work raised no conflict", async () => {
    installMockPlatform({}, {});
    open("data/rows.csv").doc.dirty = true;
    await noteFileRemoved("data/rows.csv");
    expect(workspace.tabs.has("data/rows.csv")).toBe(true);
    expect(statusMessages).toEqual([
      "rows.csv was removed from disk while it had unsaved edits. Saving writes it again.",
    ]);
  });

  test("leaves the tab of a file that was only replaced for a moment", async () => {
    installMockPlatform({}, { "pages/index.json": "{}" });
    open("pages/index.json");
    await noteFileRemoved("pages/index.json");
    expect(workspace.tabs.has("pages/index.json")).toBe(true);
    expect(statusMessages).toEqual([]);
  });

  test("leaves a co-edited tab to its room", async () => {
    installMockPlatform({}, {});
    open("pages/shared.json");
    registerCollabPath("pages/shared.json");
    try {
      await noteFileRemoved("pages/shared.json");
    } finally {
      unregisterCollabPath("pages/shared.json");
    }
    expect(workspace.tabs.has("pages/shared.json")).toBe(true);
    expect(statusMessages).toEqual([]);
  });

  test("leaves the tab of a file this window is renaming or deleting", async () => {
    installMockPlatform({}, {});
    open("pages/leaving.json");
    await whileLeaving("pages", () => noteFileRemoved("pages/leaving.json"));
    expect(workspace.tabs.has("pages/leaving.json")).toBe(true);
    expect(statusMessages).toEqual([]);
  });

  test("leaves a tab that has moved off the removed path", () => {
    installMockPlatform({}, {});
    const tab = open("pages/renamed.json");
    closeTabOfRemovedFile(tab, "pages/old-name.json");
    expect(workspace.tabs.has("pages/renamed.json")).toBe(true);
    expect(statusMessages).toEqual([]);
  });

  test("never answers a dot file, which no listing carries, as gone", async () => {
    installMockPlatform({}, {});
    expect(await fileIsGone(".gitignore")).toBe(false);
  });

  test("keeps the tab of a file that is there and could not be read", async () => {
    installMockPlatform(
      {
        readFile: async () => {
          throw new Error("permission denied");
        },
      },
      { "pages/locked.json": "{}" },
    );
    open("pages/locked.json");
    await reloadFileInTab("pages/locked.json");
    expect(workspace.tabs.has("pages/locked.json")).toBe(true);
  });

  test("says a file is gone when its folder is, and not when a listing fails", async () => {
    installMockPlatform({}, { "pages/index.json": "{}" });
    expect(await fileIsGone("pages/company/team.json")).toBe(true);
    expect(await fileIsGone("pages/index.json")).toBe(false);
    installMockPlatform(
      {
        listDirectory: async () => {
          throw new Error("offline");
        },
      },
      {},
    );
    expect(await fileIsGone("pages/index.json")).toBe(false);
  });
});
