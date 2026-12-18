import { describe, expect, test } from "bun:test";
import {
  findProjectEntry,
  findSiblingEntry,
  findStateEntry,
  stateEntryKey,
} from "../src/state-entry";

describe("stateEntryKey", () => {
  test("is the document's path under the root, with forward slashes", () => {
    expect(
      stateEntryKey({
        key: "a",
        root: "C:/site/",
        route: { sourcePath: String.raw`C:\site\pages\x.json` },
      }),
    ).toBe("pages/x.json#/state/a");
  });

  test("refuses a context that does not say where the entry is", () => {
    expect(() => stateEntryKey({ root: "/site" })).toThrow("did not say which document");
    expect(() =>
      stateEntryKey({ key: "a", root: "/site", route: { sourcePath: "/elsewhere/x.json" } }),
    ).toThrow("is not inside the project");
  });
});

describe("findStateEntry", () => {
  const entries = {
    "pages/a.json#/state/own": 1,
    "project.jxn#/state/shared": 2,
  };

  test("finds the document's own entry, else the project file's of that name", () => {
    expect(findStateEntry(entries, "pages/a.json#/state/own")).toBe("pages/a.json#/state/own");
    expect(findStateEntry(entries, "pages/b.json#/state/shared")).toBe("project.jxn#/state/shared");
  });

  test("finds nothing for an unknown name or a key that names no state entry", () => {
    expect(findStateEntry(entries, "pages/a.json#/state/gone")).toBeUndefined();
    expect(findStateEntry(entries, "pages/a.json")).toBeUndefined();
  });

  test("a project entry is looked up in the project file alone", () => {
    expect(findProjectEntry(entries, "shared")).toBe("project.jxn#/state/shared");
    expect(findProjectEntry(entries, "own")).toBeUndefined();
  });

  test("a sibling is looked up in the naming entry's document", () => {
    expect(findSiblingEntry(entries, "pages/a.json#/state/x", "own")).toBe(
      "pages/a.json#/state/own",
    );
    expect(findSiblingEntry(entries, "pages/c.json#/state/x", "shared")).toBe(
      "project.jxn#/state/shared",
    );
  });
});
