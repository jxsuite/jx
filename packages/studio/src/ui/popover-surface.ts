/// <reference lib="dom" />
/**
 * One way to put a surface DOCUMENT in the popover layer.
 *
 * `renderPopover` is the lit answer to the same question: it takes a template, appends an anonymous
 * slot and hands back a handle. A document cannot use it — a document CLEARS the host it is given
 * and lit renders BESIDE foreign nodes, so the two can never share a container — and every
 * converted panel would otherwise re-derive the same six steps: take a named slot, mount, wait for
 * the element's own `jx-ready`, show the platform popover, listen for its `toggle`, and tear the
 * slot down once. Three of the grid's surfaces needed exactly that on the same day, which is what
 * made it a module rather than a paragraph copied three times.
 *
 * **The panel is a `jx-popover`, so the PLATFORM owns dismissal.** Light dismissal, Escape, the top
 * layer and focus restoration to the invoker are the popover's own contract; nothing here binds a
 * document listener, and `dismissOnOutsideClick` — which the lit helper had to implement, and had
 * to un-arm again to stop a corpse closing its successor — has no counterpart because there is
 * nothing to arm.
 *
 * **Each panel owns its own slot, and that is not a detail.** A NAMED slot (`getLayerSlot`) is
 * reused while it is still parented, and the platform's own stacking is what makes that fatal:
 * showing a second `popover=auto` hides the first, the first's `toggle` runs its teardown, and the
 * teardown clears a slot the second is already mounted in — so the panel that just opened
 * disappears and nothing reports an error. A slot created here and removed here can only ever take
 * its own panel down with it. The region id is still `overlay.<kind>:<id>`, so the surface stays
 * addressable by name.
 *
 * A panel opened from a control inside an open `jx-dialog` is mounted in that dialog's overlay slot
 * (ui.md section 6), and closes with it.
 *
 * @docs extending/ui-kit
 */

import { overlaySlotFor } from "@jxsuite/ui/behaviors/dialog";
import { layerHost } from "./layers";
import { overlayRegion, REGION_ATTR } from "./regions";
import { whenOwnReady } from "./own-ready";
import { mountSurface } from "./surface";
import type { JxHostScope, JxMountOptions, JxScope } from "@jxsuite/runtime/types";
import type { MountSurfaceOptions, SurfaceHandle } from "./surface";

/** A popover panel element, as the platform's popover API sees it. */
type PanelElement = HTMLElement & {
  open?: boolean;
  showPopover: (options?: { source?: Element }) => void;
  hidePopover: () => void;
};

export interface PopoverSurfaceHandle {
  /** The named layer slot, which is what carries the `overlay.<kind>:<id>` region. */
  readonly host: HTMLElement;
  /** Settles once the document is mounted and the panel shown, or it was closed first. */
  readonly ready: Promise<void>;
  /** Whether the panel is still up. */
  readonly isOpen: () => boolean;
  /** Close it now. Idempotent, and it does not call `onDismissed`. */
  readonly close: () => void;
}

/** How a popover surface is opened. `S` is the scope's own type, held to `JxHostScope` on open. */
export interface OpenPopoverSurfaceOptions<S = JxScope> {
  /** The registered surface name — its document's root must be a `jx-popover`. */
  name: string;
  /** The panel's instance name; its region becomes `overlay.<kind>:<id>`. */
  slot: string;
  /** The reactive scope the document reads. */
  scope: S;
  /**
   * The control it was opened from. It becomes the popover's invoker, so a press on that control
   * does not light-dismiss the panel its own click is about to toggle, and focus goes back to it.
   */
  anchor?: HTMLElement | null;
  /** The platform closed it — clicked outside, Escape, or a second press on the invoker. */
  onDismissed?: () => void;
  /**
   * A node the document made exists. The one seam an island reaches its host through
   * (studio-ui-guidelines.md §9.4), passed straight to the runtime.
   */
  onNodeCreated?: JxMountOptions["onNodeCreated"];
}

/**
 * Mount a surface document into a named popover slot and show it.
 *
 * @param {OpenPopoverSurfaceOptions} options
 * @returns {PopoverSurfaceHandle}
 */
export function openPopoverSurface<S extends JxHostScope<S>>(
  options: OpenPopoverSurfaceOptions<S>,
): PopoverSurfaceHandle {
  const { anchor, name, scope, slot: slotId } = options;
  const host = document.createElement("div");
  host.style.pointerEvents = "auto";
  host.setAttribute(REGION_ATTR, overlayRegion("popover", slotId));
  (overlaySlotFor(anchor) ?? layerHost("popover")).append(host);
  const controller = new AbortController();
  let panel: PanelElement | null = null;
  let mounted: SurfaceHandle | null = null;
  let closed = false;
  // A function rather than a property read, because the signal can abort across every `await` below.
  const aborted = (): boolean => controller.signal.aborted;

  const finish = (fromPlatform: boolean): void => {
    if (closed) {
      return;
    }
    closed = true;
    controller.abort();
    mounted?.dispose();
    mounted = null;
    host.remove();
    if (fromPlatform) {
      options.onDismissed?.();
    }
  };

  /* Removing a showing popover hides it without a `toggle`, so a panel routed into a dialog hears
     the dialog's own `close` instead. `false`: the dialog tells its caller, the platform did not
     dismiss the panel. */
  host.closest("dialog")?.addEventListener(
    "close",
    () => {
      if (panel?.isConnected && panel.open) {
        panel.hidePopover();
      }
      finish(false);
    },
    { once: true, signal: controller.signal },
  );

  const ready = (async () => {
    const mountOptions: MountSurfaceOptions = { signal: controller.signal };
    if (options.onNodeCreated) {
      mountOptions.onNodeCreated = options.onNodeCreated;
    }
    const surface = await mountSurface(name, scope, host, mountOptions);
    if (aborted()) {
      return;
    }
    mounted = surface;
    /* SAFETY: `name` must register a document whose root is a `jx-popover` (see
       OpenPopoverSurfaceOptions.name), an HTMLElement carrying `open` and the popover methods. */
    panel = surface.root as PanelElement;
    /* On the PANEL as well as the slot: a popover is `position: fixed` in the top layer, so the
       slot around it has a zero-height box and the screenshots lane refuses it ("has an empty
       box"). Both carry the id; the measurement takes the last match, which is the panel. */
    panel.setAttribute(REGION_ATTR, overlayRegion("popover", slotId));
    panel.addEventListener("toggle", (event) => {
      if ("newState" in event && event.newState === "closed") {
        finish(true);
      }
    });
    /* A custom element connects asynchronously: `jx-ready` is the panel saying its `popover`
       attribute is on and it may be shown. Showing before that is a silent no-op — the panel is
       built, correctly styled, and never in the top layer. */
    if (!panel.hasAttribute("popover")) {
      await whenOwnReady(panel);
    }
    if (aborted()) {
      return;
    }
    panel.showPopover(anchor ? { source: anchor } : undefined);
  })();

  return {
    close: () => {
      if (closed) {
        return;
      }
      if (panel?.open) {
        panel.hidePopover();
      }
      finish(false);
    },
    host,
    isOpen: () => !closed,
    ready,
  };
}
