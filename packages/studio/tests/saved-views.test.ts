/**
 * The saved-view verbs over any view host (`grid/saved-views.ts`): which host is on screen, and
 * that every verb acts on that host's record. The grid panel and the Content home prove their own
 * hosts in their suites.
 */
import { flush, resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initLayers } from "../src/ui/layers";
import {
  gridViewCommands,
  openViewPanel,
  setViewHost,
  viewButtonLabel,
  viewHostIn,
} from "../src/grid/saved-views";
import {
  listSavedViews,
  loadGridLayout,
  saveGridLayout,
  saveViewAs,
} from "../src/grid/grid-layout";
import { activateTab, closeAllTabs, openTab, splitRight } from "../src/workspace/workspace";
import { makeContext } from "../src/commands/context";
import { paletteArgs } from "../src/panels/quick-search";
import type { ViewHost } from "../src/grid/saved-views";
import type { GridLayout } from "../src/grid/grid-layout";

const GRID = "grid://collection/posts";
const applied: (GridLayout | null)[] = [];

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  if (!document.querySelector(`#${id}`)) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
  }
}
initLayers();

function open(id: string) {
  return openTab({ document: { children: [], tagName: "div" }, documentPath: null, id });
}

function host(): ViewHost {
  return {
    applyLayout: (layout) => applied.push(layout),
    bump: () => {},
    columns: () => [{ editable: false, field: "title", kind: "string", title: "Title" }],
    gridId: GRID,
    grouping: () => null,
    label: "Posts",
    paneId: "primary",
    remount: () => {},
    setGrouping: () => {},
    setSort: () => {},
    tabId: "workspace://content",
  };
}

const command = (id: string) => gridViewCommands().find((each) => each.id === id)!;
/* SAFETY: `gridViewCommands()` erases each record's argument type, and the two verbs that read an
   argument read only `name`. */
const run = (id: string, args: Record<string, string> = {}) =>
  command(id).run(makeContext(), args as never);
const viewsPanel = () => document.querySelector('#layer-popover [part="views-panel"]');

beforeEach(() => {
  resetStudioState({ projectRoot: "" });
  localStorage.clear();
  applied.length = 0;
  closeAllTabs();
  open("workspace://content");
});

afterEach(() => setViewHost("primary", null));

describe("saved views over a view host", () => {
  test("no host means the verbs are disabled and refuse", () => {
    expect(viewHostIn("primary")).toBeNull();
    expect(command("grid.resetView").enablement!(makeContext())).toBeFalse();
    expect(() => run("grid.resetView")).toThrow("needs a grid or the Content home on screen");
  });

  test("a host on a pane whose active tab moved is not on screen", () => {
    setViewHost("primary", host());
    expect(viewHostIn("primary")).not.toBeNull();
    open("workspace://other");
    expect(viewHostIn("primary")).toBeNull();
    expect(command("grid.saveView").enablement!(makeContext())).toBeFalse();
  });

  test("Fill Down is offered only by a host that can fill", () => {
    setViewHost("primary", host());
    expect(command("grid.fillDown").enablement!(makeContext())).toBeFalse();
    expect(() => run("grid.fillDown")).toThrow("needs a grid on screen");

    let filled = 0;
    setViewHost("primary", {
      ...host(),
      fillDown: () => {
        filled += 1;
      },
    });
    expect(command("grid.fillDown").enablement!(makeContext())).toBeTrue();
    void run("grid.fillDown");
    expect(filled).toBe(1);
  });

  test("apply and delete offer the views of the host's record, whatever it is showing", () => {
    let showing = GRID;
    setViewHost("primary", {
      ...host(),
      get gridId() {
        return showing;
      },
    });
    for (const id of ["grid.applyView", "grid.deleteView"]) {
      // Nothing saved: a list with nothing to pick is not offered.
      expect(command(id).enablement!(makeContext())).toBeFalse();
    }
    saveViewAs(GRID, "Slow");
    for (const id of ["grid.applyView", "grid.deleteView"]) {
      expect(command(id).enablement!(makeContext())).toBeTrue();
      expect(paletteArgs(command(id))).toEqual({
        choices: [{ label: "Slow", value: "Slow" }],
        kind: "choice",
        name: "name",
      });
    }
    showing = "grid://collection/pages";
    expect(command("grid.applyView").enablement!(makeContext())).toBeFalse();
  });

  test("apply, delete and reset act on the host's record", async () => {
    setViewHost("primary", host());
    saveGridLayout(GRID, { filter: "slow" });
    saveViewAs(GRID, "Slow");
    await run("grid.resetView");
    expect(loadGridLayout(GRID)?.filter).toBeUndefined();
    expect(applied.at(-1)).toBeNull();
    await run("grid.applyView", { name: "Slow" });
    expect(applied.at(-1)?.filter).toBe("slow");
    expect(viewButtonLabel(GRID)).toBe("Slow");
    await run("grid.deleteView", { name: "Slow" });
    expect(listSavedViews(GRID)).toEqual([]);
  });

  test("a change made through one pane's host reaches another showing the same record", async () => {
    const other: (GridLayout | null)[] = [];
    open("workspace://beside");
    const beside = splitRight("workspace://beside")!;
    setViewHost(beside.id, {
      ...host(),
      applyLayout: (layout) => other.push(layout),
      paneId: beside.id,
      tabId: "workspace://beside",
    });
    activateTab("workspace://content");
    setViewHost("primary", host());
    saveGridLayout(GRID, { filter: "slow" });
    await run("grid.resetView");
    expect(other).toEqual([{}]);
    setViewHost(beside.id, null);
  });

  test("an unknown view is refused by name", () => {
    setViewHost("primary", host());
    saveViewAs(GRID, "Slow");
    expect(() => run("grid.applyView", { name: "Fast" })).toThrow(
      '"Fast" is not a saved view of Posts — it has: Slow',
    );
  });

  test("clearing a host closes its open View panel", async () => {
    const view = host();
    setViewHost("primary", view);
    const anchor = document.createElement("button");
    document.body.append(anchor);
    openViewPanel(view, anchor);
    await flush(3);
    expect(viewsPanel()).not.toBeNull();
    setViewHost("primary", null);
    await flush(3);
    expect(viewsPanel()).toBeNull();
    anchor.remove();
  });
});
