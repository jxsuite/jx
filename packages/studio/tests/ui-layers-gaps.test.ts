/**
 * Ui/layers — the three named dialog flows and how each maps a dismissal, `isModalOpen`'s reading
 * of the live DOM, and named layer slots.
 */
import { flush, mountOverlayLayers } from "./harness";
import { beforeAll, describe, expect, test } from "bun:test";
import { html } from "lit-html";
import {
  clearLayerSlot,
  getLayerSlot,
  initLayers,
  isModalOpen,
  showAlertDialog,
  showConfirmDialog,
  showPromptDialog,
  showSaveDiscardDialog,
} from "../src/ui/layers";

/** The first match of `selector` under `root`, which the test needs to exist and to be a `kind`. */
function must<T extends Element>(
  root: ParentNode,
  selector: string,
  kind: abstract new () => T,
): T {
  const found = root.querySelector(selector);
  if (!(found instanceof kind)) {
    throw new TypeError(`expected a ${kind.name} at ${selector}`);
  }
  return found;
}

function layer(id: string): HTMLElement {
  return must(document, `#layer-${id}`, HTMLElement);
}

describe("getLayerSlot before initLayers", () => {
  test("falls back to document.body when layers are not initialized", () => {
    document.body.innerHTML = "";
    const slot = getLayerSlot("popover", "pre-init");
    expect(slot.parentElement).toBe(document.body);
    clearLayerSlot("popover", "pre-init");
    expect(slot.parentElement).toBeNull();
  });
});

describe("layers after init", () => {
  beforeAll(() => {
    mountOverlayLayers(document.body);
    initLayers();
  });

  /*
   * `describe("showDialog")` was here, and it held eight tests about machinery that no longer
   * exists: a slot stamped `role="dialog"` and `aria-modal`, an accessible name scraped off an
   * `sp-dialog-wrapper`'s `headline` after the template had run, a deferred focus move into the
   * body or the wrapper's shadow buttons, a focus restore on close, and an Escape translated into
   * the wrapper's own `close` event. All of it existed because a `showDialog` body was arbitrary
   * markup rather than a dialog element.
   *
   * `surfaces/dialog.json` is a `jx-dialog` over the platform's `<dialog>`, and the platform owns
   * every one of those. So the assertions are not re-implemented against a second mechanism — the
   * ones that still have a subject are below, against the three named flows, and the rest went with
   * the thing they described. What is kept here is the one that was never about the wrapper: how a
   * dismissal reaches a flow.
   */
  describe("the flow dialogs", () => {
    test("Escape on a flow's dialog is the platform's cancel, and each helper maps it to its own value", async () => {
      const promise = showConfirmDialog("Hm", "really?");
      await flush();
      // The kit dialog is a native modal <dialog>: Escape reaches it as the platform's `cancel`,
      // Which the element dispatches on itself and the flow answers with false.
      const native = must(layer("dialog"), 'jx-dialog [part="dialog"]', HTMLElement);
      native.dispatchEvent(new Event("cancel"));
      expect(await promise).toBe(false);
      expect(layer("dialog").children).toHaveLength(0);
    });

    test("a secondary label makes it three-way: the secondary button resolves 'secondary'", async () => {
      const promise = showConfirmDialog("x.json Changed on Disk", "Which copy?", {
        cancelLabel: "Compare",
        confirmLabel: "Keep Mine",
        secondaryLabel: "Take Disk Copy",
      });
      await flush();
      const host = must(layer("dialog"), "jx-dialog", HTMLElement);
      const text = (part: string) => host.querySelector(`[part="${part}"]`)?.textContent.trim();
      expect([text("confirm"), text("secondary"), text("cancel")]).toEqual([
        "Keep Mine",
        "Take Disk Copy",
        "Compare",
      ]);
      host.dispatchEvent(new Event("secondary"));
      expect(await promise).toBe("secondary");
    });

    test("names itself from its headline, and is the dialog rather than sitting inside one", async () => {
      /* The name used to be scraped off the body and stamped on a wrapper div. It is the element's
         own now: `jx-dialog` takes `headline` and labels its `[part="dialog"]` with it, so there is
         no window in which the surface is up and nameless, and nothing outside the element claims
         to be the dialog. */
      const promise = showConfirmDialog("Delete page?", "This cannot be undone.");
      await flush();
      const dialog = layer("dialog").querySelector("jx-dialog")!;
      expect(dialog.getAttribute("headline")).toBe("Delete page?");
      expect(dialog.querySelector('[part="dialog"]')?.getAttribute("aria-label")).toBe(
        "Delete page?",
      );
      expect(layer("dialog").querySelector("[role='dialog']")).toBeNull();
      dialog.dispatchEvent(new Event("cancel"));
      expect(await promise).toBe(false);
    });
  });

  describe("showAlertDialog", () => {
    test("shows the message with a single OK, and resolves when it is acknowledged", async () => {
      const promise = showAlertDialog("Could not open x", "Failed to parse project config at /p");
      await flush();
      const dialog = must(layer("dialog"), "jx-dialog", HTMLElement);
      expect(dialog.textContent).toContain("Failed to parse project config at /p");
      expect(dialog.getAttribute("headline")).toBe("Could not open x");
      expect(dialog.querySelector('[part="cancel-label"]')).toBeNull();
      dialog.dispatchEvent(new Event("close"));
      await promise;
      expect(layer("dialog").children).toHaveLength(0);
    });
  });

  describe("isModalOpen", () => {
    test("false when the layers are empty", () => {
      expect(isModalOpen()).toBe(false);
    });

    test("true while a dialog is up, false once it resolves", async () => {
      const promise = showConfirmDialog("Blocking?", "yes");
      await flush();
      // Open state is the platform's toggle, mirrored onto the host as data-open.
      expect(isModalOpen()).toBe(true);
      must(layer("dialog"), "jx-dialog", HTMLElement).dispatchEvent(new Event("close"));
      await promise;
      expect(isModalOpen()).toBe(false);
    });

    test("true for a jx-dialog surface open in the MODAL layer", () => {
      /* The modal layer is read beside the dialog layer for the two surfaces that live in it —
         `surfaces/progress-modal.ts` and `surfaces/publish.ts`, both `jx-dialog`s. `data-open` is
         how the element mirrors the platform's own toggle (`jx-dialog.json`), so the predicate asks
         the DOM what is covering the app rather than keeping a count. */
      const slot = document.createElement("div");
      const dialog = document.createElement("jx-dialog");
      dialog.dataset.open = "";
      slot.append(dialog);
      layer("modal").append(slot);
      expect(isModalOpen()).toBe(true);
      slot.remove();
      expect(isModalOpen()).toBe(false);
    });

    test("false for a modal-layer body with no underlay (the mouse still gets through)", () => {
      const slot = document.createElement("div");
      slot.append(document.createElement("jx-dialog"));
      layer("modal").append(slot);
      expect(isModalOpen()).toBe(false);
      slot.remove();
    });
  });

  describe("showConfirmDialog", () => {
    /** The flow's dialog: the kit element, once its document has rendered. */
    async function dialog(): Promise<HTMLElement> {
      await flush();
      return must(layer("dialog"), "jx-dialog", HTMLElement);
    }
    const buttonText = (host: HTMLElement, part: string) =>
      host.querySelector(`[part="${part}"]`)?.textContent.trim() ?? null;

    test("confirm resolves true with custom labels, on a kit dialog opened modally", async () => {
      const promise = showConfirmDialog("Delete?", "Gone for good", {
        cancelLabel: "Keep",
        confirmLabel: "Delete",
        destructive: true,
      });
      const host = await dialog();
      expect(host.getAttribute("headline")).toBe("Delete?");
      expect(host.querySelector('[part="message"]')?.textContent).toBe("Gone for good");
      expect(buttonText(host, "confirm")).toBe("Delete");
      expect(buttonText(host, "cancel")).toBe("Keep");
      expect(host.querySelector<HTMLElement>('[part="confirm"]')?.dataset["variant"]).toBe(
        "negative",
      );
      expect(must(host, '[part="dialog"]', HTMLDialogElement).open).toBe(true);
      expect(host.parentElement?.dataset["jxRegion"]).toBe("overlay.dialog");
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe(true);
      expect(layer("dialog").querySelector("jx-dialog")).toBeNull();
    });

    test("close resolves false; defaults are non-destructive, and a lit message lands in the island", async () => {
      const promise = showConfirmDialog("Sure?", html`<em>rich</em>`);
      const host = await dialog();
      expect(buttonText(host, "confirm")).toBe("Confirm");
      expect(host.querySelector<HTMLElement>('[part="confirm"]')?.dataset["variant"]).toBe(
        "accent",
      );
      expect(host.querySelector('[part="island"] em')?.textContent).toBe("rich");
      expect(host.querySelector('[part="message"]')).toBeNull();
      host.dispatchEvent(new Event("close"));
      expect(await promise).toBe(false);
    });
  });

  describe("showSaveDiscardDialog", () => {
    async function dialog(): Promise<HTMLElement> {
      await flush();
      return must(layer("dialog"), "jx-dialog", HTMLElement);
    }

    test("confirm resolves 'save' with the given labels, and secondary resolves 'discard'", async () => {
      const promise = showSaveDiscardDialog("Unsaved", "Keep them?", {
        cancelLabel: "Back",
        discardLabel: "Throw away",
        saveLabel: "Keep",
      });
      const host = await dialog();
      const text = (part: string) => host.querySelector(`[part="${part}"]`)?.textContent.trim();
      expect([text("confirm"), text("secondary"), text("cancel")]).toEqual([
        "Keep",
        "Throw away",
        "Back",
      ]);
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("save");

      const second = showSaveDiscardDialog("Again", "?");
      const again = await dialog();
      again.dispatchEvent(new Event("secondary"));
      expect(await second).toBe("discard");
    });

    test("cancel and close both resolve 'cancel'", async () => {
      const cancelled = showSaveDiscardDialog("A", "?");
      const first = await dialog();
      first.dispatchEvent(new Event("cancel"));
      expect(await cancelled).toBe("cancel");
      const closed = showSaveDiscardDialog("B", "?");
      const second = await dialog();
      second.dispatchEvent(new Event("close"));
      expect(await closed).toBe("cancel");
    });
  });

  describe("showPromptDialog", () => {
    async function dialog(): Promise<HTMLElement> {
      await flush();
      return must(layer("dialog"), "jx-dialog", HTMLElement);
    }
    function field(): HTMLInputElement {
      return must(layer("dialog"), 'jx-textfield [part="input"]', HTMLInputElement);
    }
    /** Type into the field the way the kit's input event reaches the flow. */
    function type(text: string): void {
      field().value = text;
      field().dispatchEvent(new Event("input", { bubbles: true }));
    }
    const errorText = () =>
      layer("dialog").querySelector('jx-textfield [part="error"]')?.textContent.trim() ?? null;

    test("confirm resolves the trimmed value; defaults render OK/Cancel", async () => {
      const promise = showPromptDialog("Name it");
      const host = await dialog();
      expect(host.getAttribute("headline")).toBe("Name it");
      expect(host.querySelector('[part="confirm"]')?.textContent.trim()).toBe("OK");
      expect(host.querySelector('[part="cancel"]')?.textContent.trim()).toBe("Cancel");
      // No message option → no explanatory paragraph, and the field is named by the headline.
      expect(host.querySelector('[part="message"]')).toBeNull();
      expect(field().getAttribute("aria-label")).toBe("Name it");
      type("  spaced  ");
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("spaced");
      expect(layer("dialog").querySelector("jx-dialog")).toBeNull();
    });

    test("cancel and close both resolve null", async () => {
      const cancelled = showPromptDialog("A");
      const first = await dialog();
      first.dispatchEvent(new Event("cancel"));
      expect(await cancelled).toBeNull();
      const closed = showPromptDialog("B");
      const second = await dialog();
      second.dispatchEvent(new Event("close"));
      expect(await closed).toBeNull();
    });

    test("Enter in the field confirms; other keys do not", async () => {
      const promise = showPromptDialog("C", { value: "seed" });
      await dialog();
      field().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
      await flush();
      expect(layer("dialog").querySelector("jx-dialog")).not.toBeNull();
      field().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      expect(await promise).toBe("seed");
    });

    /* A paste box is this same flow with a taller field, not a second dialog
       (studio-ui-guidelines.md §12.5) — which is what the redirects import needed. Two things have
       to change together for that to be usable: the control becomes a `<textarea>`, and Enter stops
       confirming, because Enter on the second line of a pasted `_redirects` file would submit the
       dialog mid-paste. */
    test("a multiline prompt is a textarea, and Enter in it is a newline rather than a confirm", async () => {
      const promise = showPromptDialog("Paste", { multiline: true, mono: true, rows: "10" });
      const host = await dialog();
      const box = must(host, "jx-textfield textarea", HTMLTextAreaElement);
      expect(box).not.toBeNull();
      expect(host.querySelector('jx-textfield [part="input"]')?.tagName).toBe("TEXTAREA");

      box.value = "/old  /new  301";
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      await flush();
      expect(layer("dialog").querySelector("jx-dialog")).not.toBeNull();

      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("/old  /new  301");
    });

    test("a single-line prompt still confirms on Enter", async () => {
      const promise = showPromptDialog("Name", { value: "seed" });
      await dialog();
      field().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      expect(await promise).toBe("seed");
    });

    test("a blank value blocks confirm and shows the default help text", async () => {
      const promise = showPromptDialog("D");
      const host = await dialog();
      host.dispatchEvent(new Event("confirm"));
      await flush();
      expect(layer("dialog").querySelector("jx-dialog")).not.toBeNull();
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(errorText()).toBe("Enter a value.");
      /* Typing something valid empties the error in place, then confirm goes through. The region
         itself stays: it is the field's live region, and one minted with its text already inside
         announces nothing. `""` rather than `null` is what says it is still there. */
      type("ok");
      await flush();
      expect(errorText()).toBe("");
      expect(field().hasAttribute("aria-invalid")).toBe(false);
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("ok");
    });

    test("a custom validate() message blocks confirm until it passes", async () => {
      const promise = showPromptDialog("E", {
        confirmLabel: "Create",
        message: "Pick a slug",
        validate: (v) => (v.startsWith("x") ? "" : "Must start with x."),
        value: "nope",
      });
      const host = await dialog();
      expect(host.querySelector('[part="message"]')?.textContent).toBe("Pick a slug");
      expect(host.querySelector('[part="confirm"]')?.textContent.trim()).toBe("Create");
      host.dispatchEvent(new Event("confirm"));
      await flush();
      expect(errorText()).toBe("Must start with x.");
      type("xyz");
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("xyz");
    });

    test("typing keeps the same field: the document reconciles, it never rebuilds", async () => {
      const promise = showPromptDialog("F");
      const host = await dialog();
      const before = field();
      type("aa");
      type("bb");
      await flush();
      expect(field() === before).toBe(true);
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("bb");
    });

    test("select:'all' focuses the field and selects the whole value; 'stem' stops at the last dot", async () => {
      const all = showPromptDialog("G", { value: "hello" });
      let host = await dialog();
      await flush();
      expect(document.activeElement === field()).toBe(true);
      expect([field().selectionStart, field().selectionEnd]).toEqual([0, 5]);
      host.dispatchEvent(new Event("cancel"));
      await all;

      const stem = showPromptDialog("H", { select: "stem", value: "note.md" });
      host = await dialog();
      await flush();
      expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
      host.dispatchEvent(new Event("cancel"));
      await stem;

      const none = showPromptDialog("I", { select: "none", value: "as is" });
      host = await dialog();
      await flush();
      expect(document.activeElement === field()).toBe(true);
      host.dispatchEvent(new Event("cancel"));
      await none;
    });

    test("a choice renders as a native select, and a pick refreshes the placeholder and the options", async () => {
      const picked: string[] = [];
      let format = ".md";
      const promise = showPromptDialog("New file", {
        choice: {
          initial: ".md",
          label: "Format",
          onChange: (next) => {
            picked.push(next);
            format = next;
          },
          options: () => [
            { label: "Markdown", value: ".md" },
            { label: "JSON", value: ".json" },
          ],
        },
        placeholder: () => `untitled${format}`,
        validate: (v, chosen) => (v === "taken" && chosen === ".json" ? "taken.json exists." : ""),
        value: "taken",
      });
      const host = await dialog();
      /* The part is on the `jx-select`; the `<select>` inside it is what a reader drives, and what
         carries the name the element forwarded. Selectedness is read off the CONTROL rather than
         off an option's attribute — no option carries one, which is the whole point (ui.md §5.1). */
      const choice = host.querySelector<HTMLElement>('jx-select[part="choice"]')!;
      const select = choice.querySelector<HTMLSelectElement>("select")!;
      expect(select.getAttribute("aria-label")).toBe("Format");
      expect([...select.options].map((o) => [o.value, o.textContent.trim()])).toEqual([
        [".md", "Markdown"],
        [".json", "JSON"],
      ]);
      expect(select.value).toBe(".md");
      expect(host.querySelector("option[selected]")).toBeNull();
      expect(field().placeholder).toBe("untitled.md");
      // Nothing said yet: the prefill is valid for the initial format, and nobody has typed.
      expect(errorText()).toBe("");
      select.value = ".json";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await flush();
      expect(picked).toEqual([".json"]);
      expect(field().placeholder).toBe("untitled.json");
      // A pick never puts the first error under an untouched field…
      expect(errorText()).toBe("");
      // …but confirm still refuses, and from then on a pick refreshes the verdict.
      host.dispatchEvent(new Event("confirm"));
      await flush();
      expect(errorText()).toBe("taken.json exists.");
      select.value = ".md";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await flush();
      expect(errorText()).toBe("");
      host.dispatchEvent(new Event("confirm"));
      expect(await promise).toBe("taken");
    });
  });

  /*
   * Two more describes stood here — "Escape in a showDialog body that HAS a wrapper" and "a key the
   * slot does not answer" — and both tested `openOverlaySlot`'s keydown listener, which is gone
   * with `showDialog`. A `jx-dialog` is a native modal: Escape reaches it as the platform's own
   * `cancel`, which is asserted above against each of the three flows, and every other key is the
   * body's without anything having to stand aside for it.
   */
});

describe("getLayerSlot routing into an open dialog", () => {
  /** A `jx-dialog` as the kit renders it, with a control in its body and an overlay slot. */
  function fixture(open: boolean) {
    const host = document.createElement("jx-dialog");
    const inner = document.createElement("dialog");
    inner.setAttribute("part", "dialog");
    if (open) {
      inner.setAttribute("open", "");
    }
    const opener = document.createElement("button");
    const overlay = document.createElement("div");
    overlay.setAttribute("part", "overlay-slot");
    inner.append(opener, overlay);
    host.append(inner);
    document.body.append(host);
    return { host, opener, overlay };
  }

  beforeAll(() => {
    mountOverlayLayers(document.body);
    initLayers();
  });

  test("getLayerSlot routes a popover slot into the opener's open dialog, and no other layer", () => {
    const { host, opener, overlay } = fixture(true);
    const slot = getLayerSlot("popover", "routed", { opener });
    expect(slot.parentElement).toBe(overlay);
    expect(slot.dataset["jxRegion"]).toContain(":routed");
    clearLayerSlot("popover", "routed");

    const outside = document.createElement("button");
    document.body.append(outside);
    expect(getLayerSlot("popover", "outside", { opener: outside }).parentElement).toBe(
      layer("popover"),
    );
    clearLayerSlot("popover", "outside");

    // Only the popover layer routes.
    const dialogSlot = getLayerSlot("dialog", "ignored", { opener });
    expect(dialogSlot.parentElement).toBe(layer("dialog"));
    clearLayerSlot("dialog", "ignored");
    host.remove();
    outside.remove();
  });

  test("a closed dialog does not claim the slot", () => {
    const { host, opener } = fixture(false);
    const slot = getLayerSlot("popover", "closed-dialog", { opener });
    expect(slot.parentElement).toBe(layer("popover"));
    clearLayerSlot("popover", "closed-dialog");
    host.remove();
  });

  test("a cached slot that left the document is replaced, and a connected one moves to the container asked for", () => {
    const { host, opener, overlay } = fixture(true);
    const first = getLayerSlot("popover", "moving", { opener });
    expect(first.parentElement).toBe(overlay);
    // The dialog leaves the document with the slot inside it: `parentElement` is still set.
    host.remove();
    expect(first.parentElement).toBe(overlay);
    const second = getLayerSlot("popover", "moving");
    expect(second).not.toBe(first);
    expect(second.parentElement).toBe(layer("popover"));

    // A connected slot moves into the dialog when the next open is from inside one.
    const again = fixture(true);
    const moved = getLayerSlot("popover", "moving", { opener: again.opener });
    expect(moved).toBe(second);
    expect(moved.parentElement).toBe(again.overlay);
    clearLayerSlot("popover", "moving");
    again.host.remove();
  });
});
