/**
 * The toast host — the fourth overlay layer (`ui/layers.ts`).
 *
 * Three things are worth pinning here and nothing else is: that the host is a RENDERING of
 * `notify`'s store (nobody pushes DOM at it), that the recovery button is a projection of a command
 * record, and that the toast exception to §13.5's automation rule behaves the way it is written
 * down — an automation-gated infinite lifetime, and a settling toast that shows up in the idle
 * account and then stops.
 */
import { flush, mountOverlayLayers } from "./harness";
import { hintOf } from "./kit-readers";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { closeToast } from "@jxsuite/ui/behaviors/toast";
import { themeTokens } from "@jxsuite/ui/theme";
import {
  focusToastStack,
  initLayers,
  inToastLayer,
  mountToastHost,
  overlayIdleBlockers,
  toastsAreHeld,
  TOAST_ENTER_MS,
  unmountToastHost,
} from "../src/ui/layers";
import { dismiss, notify, resetNotifications, toasts } from "../src/services/notify";
import { setActiveRegistry } from "../src/commands/active-registry";
import { createCommandRegistry } from "../src/commands/registry";
import { emptyContext, makeContext } from "../src/commands/context";
import { resolveRegion } from "../src/ui/regions";
import type { CommandContext } from "../src/commands/context";

let ctx: CommandContext = emptyContext();
const ran: { id: string; args: unknown }[] = [];

/** A registry with one visible command and one that is visible but refused. */
function buildRegistry() {
  const registry = createCommandRegistry({ getContext: () => ctx });
  registry.register({
    category: "Edit",
    id: "edit.undo",
    keybinding: "mod+z",
    level: "document",
    requires: "something to undo",
    run: (_c, args) => {
      ran.push({ args, id: "edit.undo" });
    },
    title: "Undo",
    when: () => true,
    enablement: (c) => c.document.canUndo,
  });
  return registry;
}

beforeEach(() => {
  document.body.innerHTML = "";
  /* The REAL layers, not four bare divs with the right ids. That fixture could not carry the
     live-region attributes or the region stamp, which is exactly what the first test below is
     about — it used to read them out of index.html's text instead. */
  mountOverlayLayers();
  resetNotifications();
  ran.length = 0;
  ctx = makeContext({ document: { open: true, canUndo: true } });
  setActiveRegistry(buildRegistry());
  initLayers();
});

afterEach(() => {
  unmountToastHost();
  resetNotifications();
  setActiveRegistry(null);
  document.body.innerHTML = "";
});

/** The toast layer `mountOverlayLayers()` put in the body before every test. */
function host(): HTMLElement {
  const layer = document.querySelector("#layer-toast");
  if (!(layer instanceof HTMLElement)) {
    throw new TypeError("the toast layer is not mounted");
  }
  return layer;
}

/** The `timeout` prop the runtime wrote onto a `jx-toast`, which is a property and not an attribute. */
function timeoutOf(toast: Element): number {
  if ("timeout" in toast && Number.isFinite(Number(toast.timeout))) {
    return Number(toast.timeout);
  }
  throw new TypeError("the toast carries no numeric timeout");
}

/**
 * Answer every media query with `matches` until the returned spy is restored. Each answer is the
 * runtime's own `MediaQueryList` with only `matches` overridden, so nothing else about it is
 * faked.
 */
function answerMediaQueries(matches: boolean) {
  const realMatchMedia = globalThis.matchMedia.bind(globalThis);
  return spyOn(globalThis, "matchMedia").mockImplementation((query) => {
    const list = realMatchMedia(query);
    Object.defineProperty(list, "matches", { value: matches });
    return list;
  });
}

// ─── The layer itself ─────────────────────────────────────────────────────────

describe("the fourth layer", () => {
  test("resolves as `overlay.toasts` — a region that exists before anything goes wrong", () => {
    expect(resolveRegion("overlay.toasts")).toBe(host());
  });

  test("the fourth layer announces nothing of its own", async () => {
    /* The notify() service announces every record once (studio-ui-guidelines.md §13.1a), so neither the layer
       nor the jx-toast-host inside it may be a live region. */
    const layer = host();
    expect(layer.hasAttribute("role")).toBe(false);
    expect(layer.hasAttribute("aria-live")).toBe(false);
    notify.success("Copied");
    await flush();
    const stack = layer.querySelector("jx-toast-host")!;
    expect(stack.getAttribute("aria-live")).toBe("off");
    expect(stack.hasAttribute("role")).toBe(false);
    const speakers = [...document.querySelectorAll("[role], [aria-live]")].filter((el) => {
      const role = el.getAttribute("role");
      const live = el.getAttribute("aria-live");
      return role === "status" || role === "alert" || (live !== null && live !== "off");
    });
    for (const el of speakers) {
      expect(["jx-live-polite", "jx-live-assertive"]).toContain(el.id);
    }
  });
});

// ─── Rendering ────────────────────────────────────────────────────────────────

describe("rendering", () => {
  test("a notification paints a jx-toast whose variant follows its severity", async () => {
    notify.success("Copied");
    notify.info("Syncing");
    notify.warn("Careful");
    notify.error("Broke", { tier: "toast" });
    await flush();
    const rows = [...host().querySelectorAll<HTMLElement>("jx-toast")];
    // `dataset.variant` is what the element writes; a `$props` write does not reflect the attribute.
    expect(rows.map((row) => row.dataset["variant"])).toEqual([
      "positive",
      "info",
      "warning",
      "negative",
    ]);
    expect(rows[0]?.querySelector('[part="message"]')?.textContent).toBe("Copied");
  });

  test("the rendered toast carries its record's rest time", async () => {
    notify.info("brief");
    notify.warn("longer");
    await flush();
    const rows = [...host().querySelectorAll<HTMLElement>("jx-toast")];
    expect(rows.map((row) => timeoutOf(row))).toEqual([4000, 8000]);
  });

  test("four at most", async () => {
    for (let i = 1; i <= 5; i++) {
      notify.info(`m${i}`, { timeoutMs: 0 });
    }
    await flush();
    expect(host().querySelectorAll("jx-toast")).toHaveLength(4);
    expect(host().textContent).not.toContain("m1");
  });

  test("only toasts are rendered — a problem never reaches this layer", async () => {
    notify.error("Could not save.");
    await flush();
    expect(host().querySelectorAll("jx-toast")).toHaveLength(0);
  });

  test("several toasts stack in arrival order", async () => {
    notify.info("first");
    notify.info("second");
    await flush();
    expect([...host().querySelectorAll('[part="message"]')].map((e) => e.textContent)).toEqual([
      "first",
      "second",
    ]);
  });

  test("dismissing removes the record, not just the node", async () => {
    notify.info("Syncing…", { timeoutMs: 0 });
    await flush();
    host().querySelector<HTMLElement>('[part="dismiss"] [part="control"]')!.click();
    await flush();
    expect(toasts).toHaveLength(0);
    expect(host().querySelectorAll("jx-toast")).toHaveLength(0);
  });

  test("a close from the element retires the record, whatever the reason", async () => {
    for (const reason of ["timeout", "dismissed", "action"] as const) {
      notify.info(`via ${reason}`, { timeoutMs: 0 });
      await flush();
      closeToast(host().querySelector<HTMLElement>("jx-toast")!, reason);
      await flush();
      expect(toasts).toHaveLength(0);
    }
  });
});

// ─── The recovery button is a command ────────────────────────────────────────

describe("the recovery action", () => {
  test("is labelled with the COMMAND's title, not a bare Retry", async () => {
    notify.warn("Pasted", { action: "edit.undo", timeoutMs: 0 });
    await flush();
    expect(host().querySelector('[part="action"]')?.textContent.trim()).toBe("Undo");
  });

  test("runs the command with the record's args and retires the toast", async () => {
    notify.warn("Pasted", { action: "edit.undo", actionArgs: { steps: 2 }, timeoutMs: 0 });
    await flush();
    host().querySelector<HTMLElement>('[part="action"] [part="control"]')!.click();
    await flush();
    expect(ran).toEqual([{ args: { steps: 2 }, id: "edit.undo" }]);
    expect(toasts).toHaveLength(0);
  });

  test("is disabled — with the command's own reason — when the command refuses", async () => {
    ctx = makeContext({ document: { open: true, canUndo: false } });
    notify.warn("Pasted", { action: "edit.undo", timeoutMs: 0 });
    await flush();
    const action = host().querySelector<HTMLElement>('[part="action"]')!;
    const button = action.querySelector<HTMLButtonElement>('[part="control"]')!;
    expect(button.disabled).toBe(true);
    expect(action.getAttribute("title")).toContain("something to undo");
    expect(hintOf(action)).toBe("Undo — requires something to undo");
  });

  test("an unregistered command id renders no button at all", async () => {
    // This is what lets a call site name a capability that lands next phase without shipping a
    // Dead control in the meantime.
    notify.warn("Attach failed", { action: "collab.share", timeoutMs: 0 });
    await flush();
    expect(host().querySelector('[part="action"]')).toBeNull();
  });

  test("pressed with no registry to reach, it leaves the toast where it is", async () => {
    /* The kit closes a toast on any click in its `action` slot, including one `runAction` declines.
       The toast survives because clearing the registry re-projects `hasAction: false`, which
       removes the button before the press. */
    notify.warn("Pasted", { action: "edit.undo", timeoutMs: 0 });
    await flush();
    const button = host().querySelector<HTMLElement>('[part="action"] [part="control"]');
    expect(button).not.toBeNull();
    setActiveRegistry(null);
    await flush();
    expect(host().contains(button)).toBe(false);
    button!.click();
    await flush();
    expect(ran).toEqual([]);
    expect(toasts.map((record) => record.message)).toEqual(["Pasted"]);
  });

  test("no action named — no button", async () => {
    notify.info("Syncing…", { timeoutMs: 0 });
    await flush();
    expect(host().querySelector('[part="action"]')).toBeNull();
  });
});

// ─── §13.5's toast exception, the one that changes what is on screen ─────────

describe("lifetime", () => {
  test("a resting toast retires itself after its own timeout", async () => {
    // 250ms, not 10: the lifetime has to outlast the RENDER, or the toast is created and retired
    // Between the call and the flush and never appears at all — which is how this failed under
    // `--coverage`, on the first assertion, in 78ms. The property under test is that a resting
    // Toast retires itself on a real timer; how short that timer is was never part of it.
    notify.info("brief", { timeoutMs: 250 });
    await flush();
    expect(host().querySelectorAll("jx-toast")).toHaveLength(1);
    // Polled, not slept. The retirement runs on a REAL timer — that is the property under test —
    // And a fixed wait is a bet on the scheduler that loses whenever the suite runs files
    // Concurrently, which `--coverage` instrumentation stretches further still. The deadline exists
    // Only so a toast that NEVER retires fails instead of hanging; it is not a timing assertion, so
    // It is deliberately far larger than any plausible scheduling delay.
    const deadline = Date.now() + 30_000;
    while (toasts.length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    await flush();
    expect(toasts).toHaveLength(0);
  });

  test("timeoutMs 0 holds until dismissed", async () => {
    notify.info("held", { timeoutMs: 0 });
    await flush();
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(toasts).toHaveLength(1);
  });

  test("toastsAreHeld is false without ?automation=1", () => {
    expect(toastsAreHeld()).toBe(false);
  });

  test("under ?automation=1 every toast is rendered sticky", async () => {
    const search = Object.getOwnPropertyDescriptor(globalThis.location, "search");
    Object.defineProperty(globalThis.location, "search", {
      configurable: true,
      get: () => "?automation=1",
    });
    try {
      expect(toastsAreHeld()).toBe(true);
      notify.info("photographed", { timeoutMs: 5 });
      await flush();
      expect(timeoutOf(host().querySelector("jx-toast")!)).toBe(0);
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
      expect(toasts).toHaveLength(1);
    } finally {
      if (search) {
        Object.defineProperty(globalThis.location, "search", search);
      } else {
        Reflect.deleteProperty(globalThis.location, "search");
      }
    }
  });

  test("a toast under the pointer outlives its rest time", async () => {
    notify.info("reading", { timeoutMs: 400 });
    await flush();
    const toast = host().querySelector<HTMLElement>("jx-toast")!;
    toast.dispatchEvent(new Event("pointerenter"));
    await new Promise((resolve) => {
      setTimeout(resolve, 600);
    });
    expect(toasts).toHaveLength(1);
    toast.dispatchEvent(new Event("pointerleave"));
    const deadline = Date.now() + 30_000;
    while (toasts.length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    expect(toasts).toHaveLength(0);
  });

  test("a toast raised before the host mounts retires on its own clock", async () => {
    unmountToastHost();
    notify.info("early", { timeoutMs: 250 });
    mountToastHost();
    const deadline = Date.now() + 30_000;
    while (toasts.length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    expect(toasts).toHaveLength(0);
  });

  test("unmounting cancels every pending timer and clears the layer", async () => {
    // Keep the rest timer pending through the first render, even on a slow runner.
    notify.info("brief", { timeoutMs: 4000 });
    await flush();
    expect(host().querySelectorAll("jx-toast")).toHaveLength(1);
    unmountToastHost();
    expect(host().querySelectorAll("jx-toast")).toHaveLength(0);
    expect(overlayIdleBlockers()).toEqual([]);
    // The record survives — the HOST was torn down, not the notification.
    expect(toasts).toHaveLength(1);
  });
});

// ─── The idle account ────────────────────────────────────────────────────────

describe("overlayIdleBlockers", () => {
  test("is empty when nothing is on screen", () => {
    expect(overlayIdleBlockers()).toEqual([]);
  });

  test("dismissing a notification directly clears its settle window", async () => {
    const media = answerMediaQueries(false);
    try {
      const record = notify.info("syncing", { timeoutMs: 0 });
      await Promise.resolve();
      expect(overlayIdleBlockers()).toHaveLength(1);
      dismiss(record.id);
      await Promise.resolve();
      expect(overlayIdleBlockers()).toEqual([]);
    } finally {
      media.mockRestore();
    }
  });

  test("only the replacement of a keyed toast can block idle", async () => {
    const media = answerMediaQueries(false);
    try {
      notify.info("syncing", { key: "sync", timeoutMs: 0 });
      await Promise.resolve();
      const next = notify.success("synced", { key: "sync", timeoutMs: 0 });
      await Promise.resolve();
      const blockers = overlayIdleBlockers();
      expect(blockers).toHaveLength(1);
      expect(blockers[0]).toContain(next.id);
    } finally {
      media.mockRestore();
    }
  });

  test("names a settling toast, then stops — a RESTING toast is not a blocker", async () => {
    // Reduced motion would (correctly) mean no settle window at all, so state the other case.
    const media = answerMediaQueries(false);
    try {
      notify.info("settling", { timeoutMs: 0 });
      await flush();
      expect(overlayIdleBlockers()).toHaveLength(1);
      expect(overlayIdleBlockers()[0]).toContain("settling in");
      await new Promise((resolve) => {
        setTimeout(resolve, TOAST_ENTER_MS + 40);
      });
      expect(overlayIdleBlockers()).toEqual([]);
      expect(toasts).toHaveLength(1);
    } finally {
      media.mockRestore();
    }
  });

  test("a settled toast does not settle again when another arrives", async () => {
    const media = answerMediaQueries(false);
    try {
      notify.info("first", { timeoutMs: 0 });
      await flush();
      await new Promise((resolve) => {
        setTimeout(resolve, TOAST_ENTER_MS + 40);
      });
      notify.info("second", { timeoutMs: 0 });
      await flush();
      const blockers = overlayIdleBlockers();
      expect(blockers).toHaveLength(1);
      expect(blockers[0]).toContain(toasts[1]!.id);
    } finally {
      media.mockRestore();
    }
  });

  test("the settle window covers the kit's entry transition", () => {
    expect(TOAST_ENTER_MS).toBeGreaterThanOrEqual(
      Number(String(themeTokens["--jx-dur-1"]).replace("ms", "")),
    );
  });

  test("under reduced motion there is no settle window to wait for", async () => {
    const media = answerMediaQueries(true);
    try {
      notify.info("no animation", { timeoutMs: 0 });
      await flush();
      expect(overlayIdleBlockers()).toEqual([]);
    } finally {
      media.mockRestore();
    }
  });
});

// ─── The key into the stack ──────────────────────────────────────────────────

describe("focusing the stack", () => {
  test("with nothing on screen there is nothing to focus", () => {
    expect(focusToastStack()).toBe(false);
  });

  test("puts focus on the first control, and Escape gives it back", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    notify.info("hello", { timeoutMs: 0 });
    await flush();
    outside.focus();
    expect(focusToastStack()).toBe(true);
    expect(inToastLayer(document.activeElement)).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    expect(document.activeElement).toBe(outside);
  });

  test("inToastLayer is false for a null target and for the rest of the page", () => {
    expect(inToastLayer(null)).toBe(false);
    expect(inToastLayer(document.body)).toBe(false);
    expect(inToastLayer(host())).toBe(true);
  });
});
