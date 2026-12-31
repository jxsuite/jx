import "./with-dom.ts";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { getNestedStyle } from "@jxsuite/schema/guards";

import { documentStyleText } from "@jxsuite/runtime";
import { documents } from "../src/documents.ts";
import { registerUi } from "../src/index.ts";
import { close, onCommand, overlaySlotFor, showModal } from "../src/behaviors/dialog.ts";
import type { DialogState } from "../src/behaviors/dialog.ts";

const tick = () =>
  new Promise((r) => {
    setTimeout(r, 0);
  });

type JxDialog = HTMLElement & {
  open: boolean;
  headline: string;
  destructive: boolean;
  confirmDisabled: boolean;
};

beforeAll(async () => {
  await registerUi();
});
afterEach(() => {
  document.body.replaceChildren();
});

async function dialog(
  attrs: Record<string, string> = {},
  body = "Are you sure?",
): Promise<JxDialog> {
  /* SAFETY: registerUi() in beforeAll defined jx-dialog, so createElement returns the upgraded
     element, which carries every reactive property `JxDialog` lists from its component document. */
  const el = document.createElement("jx-dialog") as JxDialog;
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  el.append(body);
  document.body.append(el);
  await tick();
  return el;
}
const inner = (el: Element) => el.querySelector<HTMLDialogElement>('[part="dialog"]')!;
const part = (el: Element, name: string) => el.querySelector<HTMLElement>(`[part="${name}"]`);
const buttonIn = (el: Element, name: string) =>
  part(el, name)?.querySelector<HTMLButtonElement>('[part="control"]') ?? null;

describe("jx-dialog", () => {
  test("is a native dialog named by its headline, with the reader's answers as buttons", async () => {
    const el = await dialog({
      headline: "Delete page?",
      "confirm-label": "Delete",
      "cancel-label": "Keep",
    });
    expect(inner(el).tagName).toBe("DIALOG");
    expect(inner(el).getAttribute("aria-label")).toBe("Delete page?");
    expect(part(el, "headline")?.textContent).toBe("Delete page?");
    expect(part(el, "body")?.textContent).toContain("Are you sure?");
    expect(buttonIn(el, "confirm")?.textContent.trim()).toBe("Delete");
    expect(buttonIn(el, "cancel")?.textContent.trim()).toBe("Keep");
    expect(part(el, "secondary")).toBeNull();
    // Closed at rest, and not dismissible by a stray click unless asked.
    expect(inner(el).open).toBe(false);
    expect(inner(el).getAttribute("closedby")).toBe("closerequest");
  });

  test("announces jx-ready once it has rendered its native dialog", async () => {
    const el = document.createElement("jx-dialog");
    const ready = new Promise<boolean>((resolve) => {
      el.addEventListener("jx-ready", () => resolve(el.querySelector('[part="dialog"]') !== null), {
        once: true,
      });
    });
    document.body.append(el);
    expect(await ready).toBe(true);
  });

  test("showModal opens it modally, mirrors open, and close closes it", async () => {
    const el = await dialog({ headline: "Rename" });
    showModal(el);
    await tick();
    expect(inner(el).open).toBe(true);
    expect(el.open).toBe(true);
    expect(el.dataset["open"]).toBeDefined();
    showModal(el);
    expect(inner(el).open).toBe(true);
    const closed: string[] = [];
    el.addEventListener("close", () => closed.push("close"));
    close(el, "done");
    await tick();
    expect(inner(el).open).toBe(false);
    expect(el.open).toBe(false);
    expect(inner(el).returnValue).toBe("done");
    expect(closed).toEqual(["close"]);
  });

  test("confirm dispatches confirm and leaves the dialog open; cancel says so and closes", async () => {
    const el = await dialog({ headline: "Save?", "secondary-label": "Discard" });
    showModal(el);
    await tick();
    const heard: string[] = [];
    for (const name of ["confirm", "secondary", "cancel", "close"]) {
      el.addEventListener(name, () => heard.push(name));
    }
    buttonIn(el, "confirm")!.click();
    expect(heard).toEqual(["confirm"]);
    expect(inner(el).open).toBe(true);
    buttonIn(el, "secondary")!.click();
    expect(heard).toEqual(["confirm", "secondary"]);
    buttonIn(el, "cancel")!.click();
    await tick();
    expect(heard).toEqual(["confirm", "secondary", "cancel", "close"]);
    expect(inner(el).open).toBe(false);
  });

  test("confirm-disabled keeps the primary answer in the footer, disabled, and silent", async () => {
    const el = await dialog({ headline: "Open", "confirm-label": "Open", "confirm-disabled": "" });
    showModal(el);
    await tick();
    const heard: string[] = [];
    el.addEventListener("confirm", () => heard.push("confirm"));
    const control = buttonIn(el, "confirm")!;
    expect(control.textContent.trim()).toBe("Open");
    expect(control.disabled).toBe(true);
    control.click();
    expect(heard).toEqual([]);
    // A host that has its answer flips the property, and the same button answers.
    el.confirmDisabled = false;
    await tick();
    expect(buttonIn(el, "confirm")!.disabled).toBe(false);
    buttonIn(el, "confirm")!.click();
    expect(heard).toEqual(["confirm"]);
  });

  test("confirm-loading shows the answer as working and swallows another press", async () => {
    const el = await dialog({ headline: "Add", "confirm-label": "Adding", "confirm-loading": "" });
    showModal(el);
    await tick();
    const heard: string[] = [];
    el.addEventListener("confirm", () => heard.push("confirm"));
    const control = buttonIn(el, "confirm")!;
    expect(control.getAttribute("aria-busy")).toBe("true");
    expect(control.disabled).toBe(false);
    control.click();
    // One dispatched at the jx-button itself passes the inner control's guard.
    el.querySelector<HTMLElement>('[part="confirm"]')!.click();
    expect(heard).toEqual([]);
  });

  test("open, the box is a column whose body scrolls and whose header and footer stay put", () => {
    /* The layout itself is the engine's to measure; what this pins is the rule set that produces
       it, because a dialog that scrolled as one drew a second scrollbar beside any list its body
       scrolled for itself. Keyed on [open] so the UA's display: none still hides a closed one. */
    const { style } = documents["jx-dialog"]!;
    const block = (selector: string) => getNestedStyle(style, selector);
    expect(block('& > [part="dialog"][open]')).toMatchObject({
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
    });
    expect(block('& > [part="dialog"]')!["display"]).toBeUndefined();
    expect(block('& > [part="dialog"] > [part="body"]')).toMatchObject({
      flex: "1 1 auto",
      minHeight: "0",
      overflowY: "auto",
    });
    /* A scroll that reaches either end stops there rather than chaining to the page underneath,
       which a modal has made inert but not unscrollable. */
    expect(block('& > [part="dialog"]')!["overscrollBehavior"]).toBe("contain");
    expect(block('& > [part="dialog"] > [part="body"]')!["overscrollBehavior"]).toBe("contain");
    expect(
      block('& > [part="dialog"] > [part="header"], & > [part="dialog"] > [part="footer"]'),
    ).toEqual({ flex: "none" });
    // The widest step, for two panes side by side.
    expect(block('&[data-size="xl"] > [part="dialog"]')).toEqual({ width: "min(92vw, 60rem)" });
  });

  test("the platform's cancel (Escape, a light dismissal) is dispatched as cancel", async () => {
    const el = await dialog({ headline: "Hm", dismissible: "" });
    expect(inner(el).getAttribute("closedby")).toBe("any");
    showModal(el);
    await tick();
    const heard: string[] = [];
    el.addEventListener("cancel", () => heard.push("cancel"));
    inner(el).dispatchEvent(new Event("cancel"));
    expect(heard).toEqual(["cancel"]);
    expect(el.open).toBe(false);
  });

  test("a --show invoker command opens it and --close closes it, so a page needs no script", async () => {
    const el = await dialog({ headline: "Invoked" });
    const command = (name: string) =>
      Object.assign(new Event("command", { bubbles: true }), { command: name });
    el.dispatchEvent(command("--show"));
    await tick();
    expect(inner(el).open).toBe(true);
    el.dispatchEvent(command("--close"));
    await tick();
    expect(inner(el).open).toBe(false);
    // A built-in command never reaches a custom element; an unknown custom one does nothing.
    el.dispatchEvent(command("--dance"));
    expect(inner(el).open).toBe(false);
  });

  test("Enter never lands on a destructive action: focus goes to confirm, or to cancel when it destroys", async () => {
    /*
     * `showModal()` focuses the first focusable descendant unless something claims `autofocus`, and
     * the footer's DOM order is secondary, cancel, confirm — so an unclaimed save-or-discard dialog
     * opened with focus on DISCARD, and a reader answering the way people answer dialogs, with
     * Enter, threw their work away. Measured in Chrome 152 before this attribute existed.
     */
    const saveOrDiscard = await dialog({
      "cancel-label": "Cancel",
      "confirm-label": "Save",
      headline: "Unsaved changes",
      "secondary-label": "Discard",
    });
    expect(buttonIn(saveOrDiscard, "confirm")?.hasAttribute("autofocus")).toBe(true);
    expect(buttonIn(saveOrDiscard, "cancel")?.hasAttribute("autofocus")).toBe(false);

    // A destructive primary hands it to the safe answer instead.
    const destructive = await dialog({
      "confirm-label": "Delete",
      destructive: "",
      headline: "Delete page?",
    });
    expect(buttonIn(destructive, "confirm")?.hasAttribute("autofocus")).toBe(false);
    expect(buttonIn(destructive, "cancel")?.hasAttribute("autofocus")).toBe(true);
  });

  test("destructive draws the primary action in the negative variant; size and empty labels", async () => {
    const el = await dialog({
      destructive: "",
      "cancel-label": "",
      "confirm-label": "Erase",
      size: "lg",
    });
    expect(part(el, "confirm")?.dataset["variant"]).toBe("negative");
    expect(el.dataset["size"]).toBe("lg");
    expect(part(el, "cancel")).toBeNull();
    expect(part(el, "header")?.childElementCount).toBe(0);
    const plain = await dialog({ headline: "Plain" });
    expect(part(plain, "confirm")?.dataset["variant"]).toBe("accent");
  });

  test("closing a dialog that is already closed does nothing", async () => {
    /* `close(host)` is a public door: a host calls it from a command, a keystroke and a cleanup
       path, so it is reached on an already-closed dialog routinely. Returning early is what keeps
       it from firing a second `close` event and a second synthetic toggle, which would take the
       element's mirrored `open` through a state it was never in. */
    const el = await dialog({ headline: "Delete this page?" });
    const seen: string[] = [];
    el.addEventListener("close", () => seen.push("close"));
    expect(inner(el).open).toBe(false);
    close(el);
    expect(seen).toEqual([]);

    showModal(el);
    expect(inner(el).open).toBe(true);
    close(el, "confirm");
    await tick();
    expect(inner(el).open).toBe(false);
    expect(inner(el).returnValue).toBe("confirm");
    const after = seen.length;
    close(el);
    expect(seen.length).toBe(after);
  });

  test("its slot leaves no node, and the -slot parts that survive are the $switch cells", async () => {
    /* Eight `-slot` names in the document and two kinds behind them. `body-slot` is a real
       `<slot>`: distribution replaces it with its matches, so it names nothing at runtime and the
       reader's content is a DIRECT child of `[part="body"]`, which is what the padding rule
       expects. The other five are ordinary elements — three `$switch` containers for the footer's
       buttons, whose `display: contents` rule still has something to address, and the plain
       `[part="overlay-slot"]` div that specs/ui.md §6 gives a popover opened from inside a modal
       dialog. Measured in Chrome 152: the body box is 383x66 and holds the paragraph itself. */
    const el = await dialog({ headline: "Save?", "secondary-label": "Discard" }, "Are you sure?");
    expect(el.querySelectorAll("slot").length).toBe(0);
    expect(part(el, "body-slot")).toBeNull();
    const body = part(el, "body")!;
    expect(body.textContent).toBe("Are you sure?");
    expect(body.childNodes.length).toBe(1);
    expect(body.firstChild?.nodeType).toBe(3);
    for (const name of ["secondary-slot", "cancel-slot", "confirm-slot", "overlay-slot"]) {
      expect(part(el, name), name).not.toBeNull();
      expect(part(el, name)!.localName, name).toBe("div");
    }
    // Each `$switch` cell holds its own button, so `display: contents` is what keeps the footer's
    // Flex row measuring the buttons rather than the cells.
    expect(part(el, "secondary-slot")!.firstElementChild?.localName).toBe("jx-button");
    expect(part(el, "confirm-slot")!.firstElementChild?.localName).toBe("jx-button");
  });

  test("needs no display opt-out: it declares contents, and the UA hides the inner dialog", async () => {
    /* The `display: revert` the three popovers carry is not for this one. The host already
       declares `display: contents` in its base block, so `declaresDisplay` is satisfied and
       nothing is injected — and the element the UA's `dialog:not([open]) { display: none }` rule
       hides is the inner `<dialog>`, an ordinary element that never receives an injected display
       at all. Measured in Chrome 152: the host computes `contents`, and the inner dialog computes
       `none` at 0x0 closed and `block` at 384x143 open. */
    const doc = documents["jx-dialog"]!;
    const { style } = doc;
    expect(style?.["display"]).toBe("contents");
    expect(getNestedStyle(style, "&[hidden]")!["display"]).toBe("none");
    expect(Array.isArray(doc.children) && doc.children[0]).toMatchObject({ tagName: "dialog" });
    expect(JSON.stringify(style)).not.toContain("revert");
    const el = await dialog({ headline: "Rename" });
    expect(inner(el).localName).toBe("dialog");
  });

  test("close on a host with no inner dialog is inert", () => {
    // A host mid-teardown, or one whose subtree a caller replaced. It must not throw.
    const bare = document.createElement("jx-dialog");
    expect(() => {
      close(bare);
    }).not.toThrow();
  });

  test("an invoker command off a jx-dialog does nothing, for a listener bound somewhere else", () => {
    // `onCommand` reads `hostOf` off the event's own `currentTarget`; a button with no jx-dialog
    // Ancestor at all is the shape of a listener a surface bound to the wrong element.
    const state: DialogState = { confirmLoading: false, dismissible: false, open: false };
    const stray = document.createElement("button");
    document.body.append(stray);
    const event = Object.assign(new Event("command", { bubbles: true }), { command: "--show" });
    Object.defineProperty(event, "currentTarget", { value: stray });
    expect(() => {
      onCommand(state, event);
    }).not.toThrow();
    expect(state.open).toBe(false);
  });

  test("skips the synthetic toggle when the platform already defines ToggleEvent", async () => {
    /* Chrome fires `beforetoggle`/`toggle` on a dialog itself since 2024, so on that engine the
       synthetic dispatch would be a second `toggle` the platform already sent. The guard is the
       `typeof ToggleEvent` check; the test DOM has none, so it is stubbed to prove the early
       return, not the dispatch that runs on every other test here. */
    const el = await dialog({ headline: "Native" });
    const original = Object.getOwnPropertyDescriptor(globalThis, "ToggleEvent");
    Object.defineProperty(globalThis, "ToggleEvent", {
      configurable: true,
      value: class extends Event {},
      writable: true,
    });
    try {
      const seen: string[] = [];
      inner(el).addEventListener("toggle", () => seen.push("toggle"));
      showModal(el);
      expect(inner(el).open).toBe(true);
      expect(seen).toEqual([]);
      close(el);
      expect(inner(el).open).toBe(false);
      expect(seen).toEqual([]);
    } finally {
      if (original === undefined) {
        Reflect.deleteProperty(globalThis, "ToggleEvent");
      } else {
        Object.defineProperty(globalThis, "ToggleEvent", original);
      }
    }
  });
});

describe("jx-dialog fade", () => {
  const style = documents["jx-dialog"].style ?? {};
  const rule = (key: string) => getNestedStyle(style, key) ?? {};
  const OPEN = '& > [part="dialog"][open]';

  test("fades the dialog and its backdrop: exit in the base rules, entry in the open rules, and no display in @starting-style", () => {
    const base = rule('& > [part="dialog"]');
    for (const value of [base, getNestedStyle(base, "&::backdrop") ?? {}]) {
      const transition = String(value["transition"]);
      expect(transition).toContain("opacity var(--jx-dur-1) var(--jx-ease-in)");
      expect(transition).toContain("display var(--jx-dur-1) allow-discrete");
      expect(transition).toContain("overlay var(--jx-dur-1) allow-discrete");
      expect(value["opacity"]).toBe("0");
    }
    for (const entry of [rule(OPEN), rule(`${OPEN}::backdrop`)]) {
      const transition = String(entry["transition"]);
      expect(transition).toContain("opacity var(--jx-dur-2) var(--jx-ease-out)");
      expect(transition).toContain("display var(--jx-dur-2) allow-discrete");
      expect(transition).toContain("overlay var(--jx-dur-2) allow-discrete");
      expect(entry["opacity"]).toBe("1");
    }
    const starting = rule("@starting-style");
    expect(Object.keys(starting)).toEqual([OPEN, `${OPEN}::backdrop`]);
    const serialized = JSON.stringify(starting);
    expect(serialized.includes("display")).toBe(false);
    expect(serialized.includes('"opacity":"0"')).toBe(true);
  });

  test("emits the starting style after the open rule it overrides", async () => {
    const el = await dialog();
    const css = documentStyleText();
    const lines = css.split("\n");
    const open = lines.findIndex((l) => l.includes('[part="dialog"][open] {'));
    const start = lines.findIndex((l) => l.includes("@starting-style"));
    expect(open).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(open);
    expect(css).toContain('[part="dialog"][open]::backdrop');
    expect(el.isConnected).toBe(true);
  });
});

describe("overlaySlotFor", () => {
  const slotOf = (el: Element) =>
    inner(el).querySelector<HTMLElement>(':scope > [part="overlay-slot"]');

  test("answers the open dialog's overlay slot for a node inside it, and null outside it or while it is closed", async () => {
    const el = await dialog();
    const button = document.createElement("button");
    el.append(button);
    const outside = document.createElement("button");
    document.body.append(outside);
    expect(overlaySlotFor(button)).toBeNull();
    showModal(el);
    expect(overlaySlotFor(button)).toBe(slotOf(el)!);
    expect(overlaySlotFor(outside)).toBeNull();
    expect(overlaySlotFor(null)).toBeNull();
    close(el);
    expect(overlaySlotFor(button)).toBeNull();
  });

  test("walks past a closed jx-dialog to the open one around it, and never into a nested dialog's slot", async () => {
    const outer = await dialog();
    const nested = document.createElement("jx-dialog");
    const button = document.createElement("button");
    nested.append(button);
    outer.append(nested);
    await tick();
    showModal(outer);
    expect(overlaySlotFor(button)).toBe(slotOf(outer)!);
    showModal(nested);
    expect(overlaySlotFor(button)).toBe(slotOf(nested)!);
    expect(slotOf(nested)).not.toBe(slotOf(outer));
    // A host that has not rendered yet has no inner dialog, so it is skipped too.
    const bare = document.createElement("jx-dialog");
    const control = document.createElement("button");
    bare.append(control);
    document.body.append(bare);
    expect(overlaySlotFor(control)).toBeNull();
  });
});
