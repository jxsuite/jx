/** Store gaps — the hover/clipboard/canvas branches of updateSession and the shell-ref guard. */
import { resetWorkspaceWithTab } from "./harness";
import { afterEach, describe, expect, test } from "bun:test";
import { requireShellRef, updateSession } from "../src/store";
import { closeAllTabs } from "../src/workspace/workspace";
import type { JxMutableNode } from "@jxsuite/schema/types";

afterEach(() => {
  closeAllTabs();
});

describe("requireShellRef", () => {
  test("hands back a region the shell has", () => {
    const region = document.createElement("div");
    expect(requireShellRef(region, "left-panel")).toBe(region);
  });

  test("throws a TypeError naming a region initShellRefs() has not found", () => {
    expect(() => requireShellRef(null, "left-panel")).toThrow(
      new TypeError("#left-panel is not in the shell yet; initShellRefs() has not found it"),
    );
  });
});

describe("updateSession", () => {
  test("writes hover, clipboard, and canvas patches to the tab it is GIVEN", () => {
    const tab = resetWorkspaceWithTab();
    const clip: JxMutableNode = { tagName: "p", textContent: "copied" };
    updateSession(tab, {
      canvas: { error: "boom", status: "error" },
      clipboard: clip,
      hover: ["children", 0],
      selection: [["children", 1]],
    });
    expect(tab.session.hover).toEqual(["children", 0]);
    expect(tab.session.selection).toEqual([["children", 1]]);
    expect(tab.session.clipboard).toEqual(clip);
    expect(tab.session.canvas.status).toBe("error");
    expect(tab.session.canvas.error).toBe("boom");
  });

  test("is a no-op with no tab", () => {
    closeAllTabs();
    expect(() => updateSession(null, { hover: ["children", 0] })).not.toThrow();
  });
});
