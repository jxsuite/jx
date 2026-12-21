/**
 * The Outline's right-click and the canvas's right-click open one element menu
 * (studio-ui-guidelines.md §12.1): for the same element they must draw the same rows, in the same
 * order, with the same chords, enablement and reasons. The rows are read off the rendered popover
 * in both directions, so a row one opener adds or drops fails here whatever record it came from.
 */
import { flush, resetWorkspaceWithTab } from "./harness";
import { mountOutline, needRow, openEveryRow, outlineHost, resetOutline } from "./outline-fixture";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { closeAllTabs } from "../src/workspace/workspace";
import { pathKey } from "../src/store";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type { JxPath } from "../src/state";

void mock.module("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: () => () => {},
}));

const { makeCanvasContextMenuHandler } = await import("../src/editor/canvas-context-menu");
const { dismissContextMenu } = await import("../src/editor/context-menu");
const { repaintOutline } = await import("../src/panels/layers-panel");

/** One rendered row, as a reader of the menu sees it: no DOM node, only its strings. */
interface MenuRow {
  id: string | undefined;
  title: string;
  chord: string;
  disabled: boolean;
  reason: string;
}

/** Every row element of the one menu on screen, in order. */
function menuItems(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#layer-popover jx-menu-item[data-command-id]"),
  ];
}

/** Every row of the one menu on screen, in order, as strings. */
function menuRows(): MenuRow[] {
  return menuItems().map((item) => ({
    chord: item.querySelector("kbd")?.textContent.trim() ?? "",
    disabled: item.getAttribute("aria-disabled") === "true",
    id: item.dataset.commandId,
    reason: item.querySelector('[slot="description"]')?.textContent.trim() ?? "",
    title: item.querySelector('[part="label"]')?.textContent.trim() ?? "",
  }));
}

/** The element menu the canvas's right-click opens, for the element at `path`. */
async function canvasRows(path: JxPath): Promise<MenuRow[]> {
  makeCanvasContextMenuHandler().show({ clientX: 10, clientY: 20, path });
  await flush();
  const rows = menuRows();
  dismissContextMenu();
  await flush();
  return rows;
}

/** The element menu the Outline's right-click opens, for the row at `path`. */
async function outlineRows(host: HTMLElement, path: JxPath): Promise<MenuRow[]> {
  openEveryRow(host);
  await mountOutline(host);
  needRow(host, pathKey(path)).dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }),
  );
  await flush(3);
  const rows = menuRows();
  dismissContextMenu();
  await flush();
  return rows;
}

/** A div with a div and a heading under it, so both elements have a sibling to address. */
function makeDoc(): JxMutableNode {
  return {
    children: [
      { tagName: "div", textContent: "Block" },
      { tagName: "h1", textContent: "Heading" },
    ],
    tagName: "div",
  };
}

let host: HTMLElement;

beforeEach(() => {
  host = outlineHost();
  resetWorkspaceWithTab(makeDoc());
});

afterEach(() => {
  dismissContextMenu();
  resetOutline();
  closeAllTabs();
});

const ELEMENTS: [string, JxPath][] = [
  ["a div", ["children", 0]],
  ["a heading", ["children", 1]],
];

/** Both openers draw the same element menu for the element at `path`: the same rows, in order. */
async function expectSameRows(path: JxPath): Promise<void> {
  const fromCanvas = await canvasRows(path);
  const fromOutline = await outlineRows(host, path);

  expect(fromCanvas.length).toBeGreaterThan(0);
  expect(fromOutline).toEqual(fromCanvas);
}

describe("the outline's right-click and the canvas's right-click", () => {
  for (const [kind, path] of ELEMENTS) {
    test(`draw the same rows for ${kind}`, () => expectSameRows(path));
  }

  test("both openers offer Set Title for a div", async () => {
    const fromCanvas = await canvasRows(["children", 0]);
    const fromOutline = await outlineRows(host, ["children", 0]);

    expect(fromCanvas.map((row) => row.id)).toContain("selection.setTitle");
    expect(fromOutline.map((row) => row.id)).toContain("selection.setTitle");
  });

  test("Set Title from the canvas opens the rename in the Outline's row", async () => {
    openEveryRow(host);
    await mountOutline(host);
    makeCanvasContextMenuHandler().show({ clientX: 10, clientY: 20, path: ["children", 0] });
    await flush();
    menuItems()
      .find((item) => item.dataset.commandId === "selection.setTitle")!
      .click();
    await flush(4);

    expect(
      needRow(host, pathKey(["children", 0])).querySelector('[part="title-input"]'),
    ).not.toBeNull();
  });

  test("the repaint a canvas Set Title hands over asks the Navigator for the Outline", async () => {
    const log = { dnd: 0, rerenders: 0 };
    openEveryRow(host);
    await mountOutline(host, log);
    const before = log.rerenders;
    repaintOutline();

    expect(log.rerenders).toBe(before + 1);
  });
});
