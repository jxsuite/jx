/**
 * The shared empty-state VOCABULARY — the words every region inherits rather than re-deciding.
 *
 * The rendering moved out: `tests/empty-state-surface.test.ts` pins what
 * `src/surfaces/empty-state.json` draws from a spec, and each converted panel pins its own
 * `[part="empty"]` block. `renderEmptyState` — the lit template these assertions used to paint — is
 * gone with its last caller, so what is left to hold is the part that was never about drawing: the
 * one verb, the stale-selection sentence, and the one action a region with no open document
 * offers.
 */
import "./with-dom.js";
import type { CommandArgValues } from "../src/commands/command-args";
import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

const openQuickSearch = mock(() => {});
void mock.module("../src/panels/quick-search.js", () => ({
  closeQuickSearch: () => {},
  initQuickSearch: () => {},
  openQuickSearch,
}));

const {
  CANVAS_VERB,
  clickAnythingTo,
  commandEmptyAction,
  emptyActionView,
  openPageAction,
  staleSelectionMessage,
} = await import("../src/panels/empty-state");
const { createCommandRegistry } = await import("../src/commands/registry");
const { emptyContext } = await import("../src/commands/context");
const { problems, resetNotifications } = await import("../src/services/notify");

beforeEach(() => {
  openQuickSearch.mockClear();
});

describe("copy helpers", () => {
  test("clickAnythingTo builds one sentence from the shared verb", () => {
    expect(clickAnythingTo("style it")).toBe("Click anything on the canvas to style it.");
    expect(clickAnythingTo("style it").startsWith(CANVAS_VERB)).toBe(true);
  });

  test("every selection surface phrases its requirement the same way", () => {
    // The regression this guards: Properties said "Select an element to inspect" while Style,
    // Immediately beside it, said "Select an element to style" — two requirements, one need.
    const outcomes = ["edit its content", "style it", "wire it up"].map((outcome) =>
      clickAnythingTo(outcome),
    );
    for (const sentence of outcomes) {
      expect(sentence.startsWith(`${CANVAS_VERB} to `)).toBe(true);
      expect(sentence.endsWith(".")).toBe(true);
    }
  });

  test("staleSelectionMessage names what is gone, then hands back the shared verb", () => {
    const message = staleSelectionMessage();
    expect(message).toContain("no longer on the page");
    expect(message).toContain(CANVAS_VERB);
  });
});

describe("openPageAction", () => {
  test("defaults to one label and runs the open-a-file surface", async () => {
    const action = openPageAction();
    expect(action.label).toBe("Open a page…");
    action.run();
    // The Quick Access module is reached through a lazy import, so the call lands a tick later.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
  });

  test("accepts a caller-supplied label", () => {
    expect(openPageAction("Open a layout…").label).toBe("Open a layout…");
  });
});

describe("emptyActionView", () => {
  test("a disabled action's hint names what it requires; an enabled one's names its chord, or nothing", () => {
    const run = () => {};
    expect(
      emptyActionView({
        disabled: true,
        label: "Keep This Document",
        requires: "a derived pane",
        run,
      }),
    ).toEqual({
      disabled: true,
      hint: "Keep This Document — requires a derived pane",
      label: "Keep This Document",
    });
    expect(emptyActionView({ chord: "⌘O", label: "Open Project…", run })).toEqual({
      disabled: false,
      hint: "Open Project… (⌘O)",
      label: "Open Project…",
    });
    expect(emptyActionView({ label: "Add a value", run }).hint).toBe("");
    // @ts-expect-error a disabled action without its reason does not type-check
    const bad: Parameters<typeof emptyActionView>[0] = { disabled: true, label: "x", run };
    expect(bad.label).toBe("x");
  });
});

describe("commandEmptyAction", () => {
  function registryWith(state: { on: boolean; visible: boolean; throws: boolean }) {
    const ran: unknown[] = [];
    const registry = createCommandRegistry({ getContext: emptyContext, mac: true });
    registry.register({
      category: "File",
      enablement: () => state.on,
      id: "test.open",
      keybinding: "mod+o",
      level: "application",
      requires: "an open project",
      run: (_ctx, args: CommandArgValues | undefined) => {
        if (state.throws) {
          throw new Error("nope");
        }
        ran.push(args);
      },
      title: "Open Project…",
      when: () => state.visible,
    });
    return { ran, registry };
  }

  test("takes title, chord and requires from the record, and runs through runReported", () => {
    resetNotifications();
    const state = { on: true, throws: false, visible: true };
    const { ran, registry } = registryWith(state);
    const enabled = commandEmptyAction(registry, "test.open", { source: "Files" });
    expect(enabled?.label).toBe("Open Project…");
    expect(enabled?.chord).toBe(registry.keymap.formatBinding("test.open"));
    expect(enabled?.disabled).toBeUndefined();
    enabled?.run();
    expect(ran).toHaveLength(1);

    state.throws = true;
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect(() => enabled?.run()).not.toThrow();
    quiet.mockRestore();
    expect(problems.some((record) => record.source === "Files")).toBe(true);

    state.on = false;
    const refused = commandEmptyAction(registry, "test.open");
    expect(refused).toMatchObject({ disabled: true, requires: "an open project" });
    resetNotifications();
  });

  test("is null with no registry, an unknown id, or a record whose when fails", () => {
    const { registry } = registryWith({ on: true, throws: false, visible: false });
    expect(commandEmptyAction(null, "test.open")).toBeNull();
    expect(commandEmptyAction(registry, "missing.id")).toBeNull();
    expect(commandEmptyAction(registry, "test.open")).toBeNull();
  });

  test("a record with no binding carries no chord", () => {
    const registry = createCommandRegistry({ getContext: emptyContext, mac: true });
    registry.register({
      category: "File",
      id: "test.plain",
      level: "application",
      run: () => {},
      title: "Plain",
    });
    expect(commandEmptyAction(registry, "test.plain")).not.toHaveProperty("chord");
  });
});
