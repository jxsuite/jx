import { resetStudioState } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import { getRecentFiles, trackRecentFile } from "../src/recent-projects";
import { closeDeletedTabs, unsavedLostLine } from "../src/files/deleted-tabs";
import { openTab, workspace } from "../src/workspace/workspace";

function open(id: string, documentPath: string | null) {
  return openTab({ document: { children: [], tagName: "div" }, documentPath, id });
}

describe("tabs a delete takes with it", () => {
  beforeEach(() => {
    resetStudioState();
  });

  test("a clean or unrelated tab adds nothing to the confirmation", () => {
    open("a", "pages/a.json");
    open("b", "pages/b.json").doc.dirty = true;
    expect(unsavedLostLine(["pages/a.json"])).toBe("");
  });

  test("unsaved work under a deleted file or folder is said out loud", () => {
    open("a", "pages/a.json").doc.dirty = true;
    open("b", "pages/b.json").doc.dirty = true;
    expect(unsavedLostLine(["pages/a.json"])).toContain("It is open with unsaved changes");
    expect(unsavedLostLine(["pages"])).toContain("2 open documents have unsaved changes");
  });

  test("a deleted folder leaves the recent files too", () => {
    resetStudioState({ projectRoot: "/p" });
    trackRecentFile({ name: "a.json", path: "pages/a.json", root: "/p" });
    closeDeletedTabs("pages");
    expect(getRecentFiles("/p")).toEqual([]);
  });

  test("closes the tabs on the path and inside it, and no neighbour with a longer name", () => {
    open("a", "pages/a.json");
    open("b", "pages-old/b.json");
    open("u", null);
    closeDeletedTabs("pages");
    expect([...workspace.tabs.keys()]).toEqual(["b", "u"]);
  });
});
