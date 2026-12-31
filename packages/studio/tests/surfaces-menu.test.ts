/**
 * The menu surface adapter on its own: what `openMenu()` owes a caller — a mounted `jx-menu` in a
 * popover layer slot that carries the region, `run` before close on select, one `onClosed` however
 * the menu went, a close that lands before the mount does, and the keyboard handed back.
 */
import "./with-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { identities } from "@jxsuite/test-support/inspect-dom";

import { flush, stubRect } from "./harness";
import { clearLayerSlot, getLayerSlot, initLayers } from "../src/ui/layers";
import type { MenuHandle } from "../src/surfaces/menu";

for (const id of ["layer-popover", "layer-modal", "layer-dialog"]) {
  const el = document.createElement("div");
  el.id = id;
  document.body.append(el);
}
initLayers();

const { openMenu, placementOf } = await import("../src/surfaces/menu");

/** The `jx-menu` members these tests read: its open state, fallback point and anchoring. */
type MenuEl = HTMLElement & {
  open: boolean;
  x: number;
  y: number;
  placement: string;
  anchored: boolean;
};

const ROWS = [
  { destructive: false, disabled: false, dividerAbove: false, id: "a", title: "Alpha" },
  {
    chord: "⌘B",
    destructive: true,
    disabled: false,
    dividerAbove: true,
    id: "b",
    title: "Beta",
  },
  {
    destructive: false,
    disabled: true,
    dividerAbove: false,
    id: "c",
    requires: "a selection",
    title: "Gamma",
  },
];

function menuIn(host: HTMLElement): MenuEl | null {
  return host.querySelector("jx-menu");
}

let open: ReturnType<typeof openMenu> | null = null;

afterEach(() => {
  open?.close();
  open = null;
});

describe("openMenu", () => {
  test("mounts a jx-menu into the popover slot that carries the region, and shows it", async () => {
    const ran: string[] = [];
    open = openMenu({
      label: "Things",
      origin: { x: 40, y: 50 },
      region: "test",
      rows: ROWS,
      run: (id) => ran.push(id),
    });
    expect(open.host.dataset.jxRegion).toBe("overlay.menu:test");
    await open.ready;
    const menu = menuIn(open.host)!;
    expect(menu.getAttribute("aria-label")).toBe("Things");
    expect(menu.x).toBe(40);
    expect(menu.y).toBe(50);
    await flush();
    expect(menu.open).toBe(true);
    const rows = [...menu.querySelectorAll<HTMLElement>("jx-menu-item")];
    expect(rows.map((row) => row.dataset.commandId)).toEqual(["a", "b", "c"]);
    expect(menu.querySelectorAll("hr")).toHaveLength(1);
    expect(rows[1]!.querySelector("kbd")!.textContent).toBe("⌘B");
    expect(rows[2]!.getAttribute("aria-disabled")).toBe("true");
    expect(rows[2]!.getAttribute("title")).toBe("a selection");
    expect(rows[2]!.querySelector('[slot="description"]')!.textContent).toBe("Needs a selection");
    expect(ran).toEqual([]);
  });

  /** A kit-shaped open dialog holding an opener, with its overlay slot. */
  function dialogFixture() {
    const host = document.createElement("jx-dialog");
    const inner = document.createElement("dialog");
    inner.setAttribute("part", "dialog");
    inner.setAttribute("open", "");
    const opener = document.createElement("button");
    const overlay = document.createElement("div");
    overlay.setAttribute("part", "overlay-slot");
    inner.append(opener, overlay);
    host.append(inner);
    document.body.append(host);
    return { host, inner, opener, overlay };
  }

  test("a menu opened from a control inside an open jx-dialog mounts in that dialog's overlay slot", async () => {
    const { host, opener, overlay } = dialogFixture();
    open = openMenu({
      label: "Things",
      opener,
      origin: { x: 0, y: 0 },
      region: "routed",
      rows: ROWS,
    });
    expect(open.host.parentElement).toBe(overlay);
    expect(open.host.dataset.jxRegion).toBe("overlay.menu:routed");
    await open.ready;
    expect(menuIn(open.host)).not.toBeNull();
    open.close();
    host.remove();
  });

  test("a menu routed into a dialog closes with it", async () => {
    const { host, inner, opener } = dialogFixture();
    let closed = 0;
    open = openMenu({
      label: "Things",
      onClosed: () => {
        closed += 1;
      },
      opener,
      origin: { x: 0, y: 0 },
      region: "routed",
      rows: ROWS,
    });
    await open.ready;
    await flush();
    inner.removeAttribute("open");
    inner.dispatchEvent(new Event("close"));
    host.remove();
    await flush();
    expect(closed).toBe(1);
    const next = getLayerSlot("popover", "routed");
    expect(next.isConnected).toBe(true);
    expect(next.parentElement?.id).toBe("layer-popover");
    clearLayerSlot("popover", "routed");
  });

  test("a radio row is a menuitemradio at either level, and a checked row without radio stays a checkbox", async () => {
    open = openMenu({
      label: "Things",
      origin: { x: 0, y: 0 },
      region: "test",
      rows: [
        {
          destructive: false,
          disabled: false,
          dividerAbove: false,
          id: "r",
          title: "R",
          checked: "true",
          radio: true,
        },
        {
          destructive: false,
          disabled: false,
          dividerAbove: false,
          id: "c",
          title: "C",
          checked: "true",
        },
        {
          destructive: false,
          disabled: false,
          dividerAbove: false,
          id: "p",
          title: "P",
          children: [
            {
              destructive: false,
              disabled: false,
              dividerAbove: false,
              id: "s",
              title: "S",
              checked: "false",
              radio: true,
            },
          ],
        },
      ],
    });
    await open.ready;
    await flush();
    const role = (id: string) =>
      menuIn(open!.host)!.querySelector(`[data-command-id="${id}"]`)!.getAttribute("role");
    expect(role("r")).toBe("menuitemradio");
    expect(role("c")).toBe("menuitemcheckbox");
    expect(role("p")).toBe("menuitem");
    expect(role("s")).toBe("menuitemradio");
  });

  test("a row's select runs the command before the menu closes, and onClosed fires once", async () => {
    const events: string[] = [];
    const handlesSeen: MenuHandle[] = [];
    open = openMenu({
      label: "Things",
      onClosed: (handle) => {
        events.push("closed");
        handlesSeen.push(handle);
      },
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
      run: (id) => {
        // The menu is still up when the command runs.
        events.push(`run:${id}`, menuIn(open!.host) ? "up" : "gone");
      },
    });
    await open.ready;
    await flush();
    menuIn(open.host)!.querySelector<HTMLElement>('[data-command-id="b"]')!.click();
    await flush();
    expect(events).toEqual(["run:b", "up", "closed"]);
    expect(handlesSeen).toHaveLength(1);
    expect(handlesSeen[0]).toBe(open);
    expect(menuIn(open.host)).toBeNull();
    // A second close is a no-op: nothing fires twice.
    open.close();
    await flush();
    expect(events).toEqual(["run:b", "up", "closed"]);
  });

  /** Press or release pointer `id` in the document, as a mouse button does. */
  function pointer(type: "pointerdown" | "pointerup" | "pointercancel", id = 1): void {
    document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id }));
  }

  /** Open the test menu and let the mount run as far as it can. */
  async function openWhileHeld(): Promise<MenuEl> {
    open = openMenu({ label: "Things", origin: { x: 0, y: 0 }, region: "test", rows: ROWS });
    await flush();
    await flush();
    return menuIn(open.host)!;
  }

  test("a menu asked for while a button is down is shown once it is released", async () => {
    // A right-click on Linux and macOS: `contextmenu` fires on the press. Shown then, the release
    // Light-dismisses it (Electron 43), so the menu waits for the release.
    pointer("pointerdown");
    const menu = await openWhileHeld();
    expect(menu.open).toBe(false);
    pointer("pointerup");
    await open!.ready;
    await flush();
    expect(menu.open).toBe(true);
  });

  test("it waits for every pointer held, and a cancelled one counts as released", async () => {
    pointer("pointerdown", 1);
    pointer("pointerdown", 2);
    const menu = await openWhileHeld();
    pointer("pointerup", 1);
    await flush();
    expect(menu.open).toBe(false);
    pointer("pointercancel", 2);
    await open!.ready;
    await flush();
    expect(menu.open).toBe(true);
  });

  test("a window that loses focus mid-press shows it rather than waiting forever", async () => {
    pointer("pointerdown");
    const menu = await openWhileHeld();
    window.dispatchEvent(new Event("blur"));
    await open!.ready;
    await flush();
    expect(menu.open).toBe(true);
  });

  test("a menu closed while it waits for the release is never shown", async () => {
    pointer("pointerdown");
    let closed = 0;
    open = openMenu({
      label: "Things",
      onClosed: () => {
        closed += 1;
      },
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
    });
    await flush();
    open.close();
    await open.ready;
    expect(closed).toBe(1);
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
    pointer("pointerup");
  });

  test("closing before the mount has finished leaves nothing behind", async () => {
    let closed = 0;
    open = openMenu({
      label: "Things",
      onClosed: () => {
        closed += 1;
      },
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
      run: () => {},
    });
    const { host } = open;
    open.close();
    open = null;
    await flush();
    expect(closed).toBe(1);
    expect(host.isConnected).toBe(false);
    expect(document.querySelector("#layer-popover jx-menu")).toBeNull();
  });

  test("a light dismissal hands the keyboard back to the opener", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    open = openMenu({
      label: "Things",
      opener,
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
      run: () => {},
    });
    await open.ready;
    await flush();
    expect(document.activeElement).not.toBe(opener);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await flush();
    expect(menuIn(open.host)).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  test("a chosen row runs with the opener focused, so a dialog it opens restores there", async () => {
    // Open Project Settings from the gear: `showModal()` remembers what is focused when it is
    // Called, and a menu row is gone by the time Escape closes the dialog.
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const focusedAtRun: (Element | null)[] = [];
    open = openMenu({
      label: "Things",
      opener,
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
      run: () => focusedAtRun.push(document.activeElement),
    });
    await open.ready;
    await flush();
    const row = menuIn(open.host)!.querySelector<HTMLElement>('[data-command-id="a"]')!;
    row.focus();
    expect(document.activeElement).toBe(row);
    row.click();
    await flush();
    expect(identities(focusedAtRun)).toEqual(identities([opener]));
    opener.remove();
  });

  test("a row chosen while focus is elsewhere does not steal it for the opener", async () => {
    const opener = document.createElement("button");
    const elsewhere = document.createElement("input");
    document.body.append(opener, elsewhere);
    const focusedAtRun: (Element | null)[] = [];
    open = openMenu({
      label: "Things",
      opener,
      origin: { x: 0, y: 0 },
      region: "test",
      rows: ROWS,
      run: () => focusedAtRun.push(document.activeElement),
    });
    await open.ready;
    await flush();
    elsewhere.focus();
    menuIn(open.host)!.querySelector<HTMLElement>('[data-command-id="a"]')!.click();
    await flush();
    expect(identities(focusedAtRun)).toEqual(identities([elsewhere]));
    opener.remove();
    elsewhere.remove();
  });

  /*
   * Where a menu hangs (ui.md §5.1): a menu with an opener hangs below it by the platform's anchor
   * positioning, and every other menu — at a pointer, right-aligned by `place`, on a floor — keeps
   * the coordinates its caller computed. Derived, so the twenty callers that already open below
   * their button need no edit, and overridable, so one that wants the trailing edge can say so.
   */
  test("placement is derived from the opener and passed to the menu", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    expect(placementOf({ opener })).toBe("block-end span-inline-end");
    expect(placementOf({})).toBe("");
    /* A caller that computed a position meant it: the pointer of a context menu, or a `place`. */
    expect(placementOf({ opener, origin: { x: 10, y: 10 } })).toBe("");
    expect(placementOf({ opener, place: () => ({ x: 0, y: 0 }) })).toBe("");
    expect(placementOf({ floor: () => 500, opener })).toBe("");
    expect(placementOf({ opener, placement: "" })).toBe("");
    expect(placementOf({ placement: "block-end span-inline-start" })).toBe(
      "block-end span-inline-start",
    );
    stubRect(opener, { height: 24, left: 100, top: 40, width: 80 });
    open = openMenu({
      label: "Things",
      opener,
      region: "test",
      rows: ROWS,
      run: () => {},
    });
    await open.ready;
    await flush();
    const menu = menuIn(open.host);
    expect(menu?.placement).toBe("block-end span-inline-end");
    /* The fallback coordinates are the opener's box, the corner the placement names. */
    expect(menu?.x).toBe(100);
    expect(menu?.y).toBe(64);
    /* Shown from the opener with a placement and no floor: anchored, and the attribute the
       document's rule keys on is there. */
    expect(menu?.anchored).toBe(true);
    expect(menu?.dataset["anchored"]).toBe("");
    open.close();
    opener.remove();
  });
});

describe("openMenu: expanded", () => {
  const base = { label: "Things", origin: { x: 0, y: 0 }, region: "test", rows: ROWS };

  test("expanded hears true once the menu shows and false however it closes", async () => {
    const heard: boolean[] = [];
    const first = openMenu({ ...base, expanded: (state) => heard.push(state), run: () => {} });
    await first.ready;
    await flush();
    expect(heard).toEqual([true]);
    menuIn(first.host)!.querySelector<HTMLElement>('[data-command-id="a"]')!.click();
    await flush();
    expect(heard).toEqual([true, false]);

    const second = openMenu({ ...base, expanded: (state) => heard.push(state), run: () => {} });
    await second.ready;
    await flush();
    // A second menu over the same region takes the slot, and the first hears that it went.
    open = openMenu({ ...base, run: () => {} });
    await open.ready;
    await flush();
    expect(heard).toEqual([true, false, true, false]);
  });

  test("a menu closed before it showed reports only false", () => {
    const heard: boolean[] = [];
    openMenu({ ...base, expanded: (state) => heard.push(state), run: () => {} }).close();
    expect(heard).toEqual([false]);
  });
});
