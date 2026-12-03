/**
 * Tests for src/files/file-move.ts: the predicate every move reads, the pending cut, and the
 * `file.cut` / `file.paste` records (studio-ui-guidelines.md §8.2).
 */
import "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  canMoveInto,
  cutEntry,
  fileMoveCommands,
  forgetCut,
  movedPath,
  noopFileMoveDeps,
  parentDir,
  registerFileMoveCommands,
  setCutEntry,
} from "../src/files/file-move";
import { createCommandRegistry } from "../src/commands/registry";
import { emptyContext } from "../src/commands/context";
import { problems, resetNotifications, toasts } from "../src/services/notify";
import type { FileMoveDeps } from "../src/files/file-move";

function openProject() {
  const ctx = emptyContext();
  return { ...ctx, project: { ...ctx.project, open: true } };
}

function setup(moved = true) {
  const calls: [string, string][] = [];
  let repaints = 0;
  const deps: FileMoveDeps = {
    move: (from, to) => {
      calls.push([from, to]);
      return Promise.resolve(moved);
    },
    repaint: () => {
      repaints += 1;
    },
  };
  const registry = createCommandRegistry({ getContext: openProject });
  registerFileMoveCommands(registry, deps);
  return { calls, registry, repaints: () => repaints };
}

beforeEach(() => {
  resetNotifications();
  setCutEntry(null);
});

afterEach(() => {
  setCutEntry(null);
});

describe("canMoveInto and movedPath", () => {
  test("canMoveInto refuses a directory onto itself, into its descendant, and into the directory already holding it, on either slash spelling", () => {
    expect(canMoveInto("a", "a")).toBe(false);
    expect(canMoveInto("a", "a/b")).toBe(false);
    expect(canMoveInto("a/x.json", "a")).toBe(false);
    expect(canMoveInto("x.json", ".")).toBe(false);
    expect(canMoveInto(String.raw`a\x.json`, "a")).toBe(false);
    expect(canMoveInto("a/b/x.json", "a")).toBe(false);
    expect(canMoveInto("a/x.json", "b")).toBe(true);
    expect(canMoveInto("x.json", "a")).toBe(true);
    expect(canMoveInto("a/x.json", ".")).toBe(true);
    expect(canMoveInto("", "a")).toBe(false);
  });

  test("movedPath composes a root target without a leading dot", () => {
    expect(movedPath("a/x.json", ".")).toBe("x.json");
    expect(movedPath("a/x.json", "b")).toBe("b/x.json");
    expect(movedPath(String.raw`a\x.json`, "b")).toBe("b/x.json");
  });

  test("parentDir answers the root for a bare name", () => {
    expect(parentDir("x.json")).toBe(".");
    expect(parentDir(String.raw`a\b\x.json`)).toBe("a/b");
  });
});

describe("the pending cut", () => {
  test("forgetCut clears a cut at or under a path and leaves an unrelated one", () => {
    setCutEntry("a/x.json");
    forgetCut("b");
    expect(cutEntry()).toBe("a/x.json");
    forgetCut("a");
    expect(cutEntry()).toBeNull();
    setCutEntry("a/x.json");
    forgetCut("a/x.json");
    expect(cutEntry()).toBeNull();
    forgetCut("a");
    expect(cutEntry()).toBeNull();
  });
});

describe("file.cut and file.paste", () => {
  test("file.cut records the entry and says so under the file-clipboard key", async () => {
    const { registry, repaints } = setup();
    await registry.run("file.cut", { entry: "a/x.json" });
    await registry.run("file.cut", { entry: "b/y.json" });
    expect(cutEntry()).toBe("b/y.json");
    expect(repaints()).toBe(2);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.message).toBe("Cut y.json. Paste it into a folder to move it.");
    expect(toasts[0]!.key).toBe("file-clipboard");
  });

  test("file.paste is disabled with its requires sentence until something is cut", () => {
    const { registry } = setup();
    expect(registry.isEnabled("file.paste")).toBe(false);
    expect(registry.disabledReason("file.paste")).toBe("a file or folder cut in the Files tree");
    setCutEntry("a/x.json");
    expect(registry.isEnabled("file.paste")).toBe(true);
  });

  test("file.paste moves the cut entry into the target, clears the cut and dismisses its toast", async () => {
    const { calls, registry } = setup();
    await registry.run("file.cut", { entry: "a/x.json" });
    expect(toasts).toHaveLength(1);
    await registry.run("file.paste", { into: "b" });
    expect(calls).toEqual([["a/x.json", "b/x.json"]]);
    expect(cutEntry()).toBeNull();
    expect(toasts).toHaveLength(0);
  });

  test("a paste that fails keeps the cut", async () => {
    const { calls, registry } = setup(false);
    await registry.run("file.cut", { entry: "a/x.json" });
    await registry.run("file.paste", { into: "b" });
    expect(calls).toHaveLength(1);
    expect(cutEntry()).toBe("a/x.json");
  });

  test("file.paste refuses an impossible target with a RangeError naming both paths", async () => {
    const { calls, registry } = setup();
    setCutEntry("a/x.json");
    let error: unknown;
    try {
      await registry.run("file.paste", { into: "a" });
    } catch (error_) {
      error = error_;
    }
    expect(error).toBeInstanceOf(RangeError);
    const said = String(error);
    expect(said).toContain("a/x.json");
    expect(said).toContain('"a"');
    expect(calls).toHaveLength(0);
    expect(problems).toHaveLength(0);
  });

  test("the noop deps move nothing and the records are project-level, on context/file only", async () => {
    expect(await noopFileMoveDeps().move("a", "b")).toBe(false);
    noopFileMoveDeps().repaint();
    for (const record of fileMoveCommands(noopFileMoveDeps())) {
      expect(record.level).toBe("project");
      expect(record.menus).toEqual(["context/file"]);
      expect(record.undo).toBe("none");
    }
  });
});
