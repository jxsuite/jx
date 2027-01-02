/// <reference lib="dom" />
/**
 * The overlay layers — the only sanctioned way to open a popover, modal, dialog or toast in Studio.
 *
 * Everything renders into one of the four fixed hosts declared in index.html (#layer-popover,
 * #layer-modal, #layer-dialog, #layer-toast), bound once at boot by initLayers(), except a popover
 * opened from inside an open `jx-dialog`, which renders in that dialog's overlay slot. Native
 * browser dialogs (`prompt`, `confirm`, `alert`) are not permitted anywhere in Studio
 * (studio-ui-guidelines.md §8.7) — use `showPromptDialog`, `showConfirmDialog`, or
 * `showSaveDiscardDialog`.
 *
 * The toast host is the fourth layer (§16.1). The stack is the kit's `jx-toast-host` of `jx-toast`
 * elements (ui.md §5.2); this module projects `services/notify.ts`'s `toasts` array into it, passes
 * each record's rest time to its toast as `timeout`, retires a record when its toast closes, and
 * publishes the transition account {@link overlayIdleBlockers} reads.
 *
 * @docs studio/interface/problems-and-progress
 */
import { isFunction, isString } from "@jxsuite/schema/guards";
import { render, nothing } from "lit-html";
import { overlaySlotFor } from "@jxsuite/ui/behaviors/dialog";
import { overlayRegion, REGION_ATTR } from "./regions";
import { openDialogSurface } from "../surfaces/dialog";
import { mountSurface, registerSurface } from "./surface";
import toastsDoc from "../surfaces/toasts.jxn?document";
import { focusStack } from "@jxsuite/ui/behaviors/toast-host";
import { dismiss, toasts } from "../services/notify";
import { activeRegistry } from "../commands/active-registry";
import { runReported } from "../commands/run-reported";
import { effect, effectScope, reactive } from "../reactivity";
import type { DialogSize, DialogSurfaceOptions } from "../surfaces/dialog";
import type { Notification, Severity } from "../services/notify";
import type { EffectScope } from "@vue/reactivity";
import type { SurfaceHandle, SurfaceOption } from "./surface";
import type { TemplateResult } from "lit-html";
import type { LayerKind } from "./regions";
import type { SelectionExtent } from "@jxsuite/ui/behaviors/textfield";

/* Null until `initLayers()` runs, and still null afterwards for a page without that host element. */
let _popoverLayer: HTMLElement | null = null;
let _modalLayer: HTMLElement | null = null;
let _dialogLayer: HTMLElement | null = null;
let _toastLayer: HTMLElement | null = null;

/**
 * The host a layer kind renders into, falling back to `<body>` before `initLayers()` has run.
 *
 * Exported for the surfaces that mount THEMSELVES into a layer rather than handing this module a
 * template — `surfaces/about.ts` is the first — so a converted surface asks for its layer by name
 * instead of reaching for `#layer-dialog` and re-deriving the fallback.
 */
export function layerHost(kind: LayerKind): HTMLElement {
  const host =
    kind === "popover"
      ? _popoverLayer
      : kind === "modal"
        ? _modalLayer
        : kind === "toast"
          ? _toastLayer
          : _dialogLayer;
  return host ?? document.body;
}

export function initLayers() {
  // The four hosts are `<div>`s in the shell frame (`src/shell/tree.ts`).
  _popoverLayer = document.querySelector<HTMLElement>("#layer-popover");
  _modalLayer = document.querySelector<HTMLElement>("#layer-modal");
  _dialogLayer = document.querySelector<HTMLElement>("#layer-dialog");
  _toastLayer = document.querySelector<HTMLElement>("#layer-toast");
  mountToastHost();
}

/**
 * Anything in the modal/dialog layers that paints a viewport-wide underlay over the app.
 *
 * It read `jx-dialog[data-open], sp-dialog-wrapper[open], sp-underlay[open]`, and the two Spectrum
 * halves were kept deliberately: the selector is a question about the LIVE DOM ("whatever blocks
 * the mouse"), so it cost nothing to keep answering it for an element a not-yet-converted surface
 * could still put in a layer. With Spectrum unregistered that argument inverts. `sp-underlay` is no
 * longer an element anybody can construct — it parses as an `HTMLUnknownElement`, which paints
 * nothing and blocks nothing — so a match on it would be a FALSE positive: the shortcuts would
 * stand down for a scrim that is not there, and ⌘S would stop working under a stray tag.
 *
 * `dialog[open]` replaces both, and it is the substrate rather than a second vocabulary:
 * `jx-dialog` renders a native `<dialog>` and opens it with `showModal()`, so the platform's top
 * layer and `::backdrop` are what actually blocks the mouse. The kit host is kept beside it because
 * it is the thing this package mounts and the attribute it mirrors is the one a test can set; a
 * surface that ever opens a bare `<dialog>` in a layer is answered by the second half.
 */
const UNDERLAID = "jx-dialog[data-open], dialog[open]";

/**
 * Whether a surface with an underlay is up — a dialog from {@link showConfirmDialog} and its two
 * siblings, or a `jx-dialog` surface mounted into the modal layer (`surfaces/progress-modal.ts`,
 * `surfaces/publish.ts`).
 *
 * Read by the app-level keyboard handlers, which must stand down while one is: an underlay swallows
 * every pointer event across the viewport, so leaving shortcuts live means <kbd>Delete</kbd>,
 * <kbd>Enter</kbd>, ⌘S and ⌘W keep hitting the document BEHIND a surface the author cannot even
 * click on. Derived from the live DOM rather than a registration counter, so the rule is simply
 * "whatever blocks the mouse blocks the keyboard" — no bookkeeping for a new modal to forget.
 */
export function isModalOpen(): boolean {
  return Boolean(_dialogLayer?.querySelector(UNDERLAID) || _modalLayer?.querySelector(UNDERLAID));
}

/**
 * Whether a popover is showing anywhere in the chrome: a kit `jx-popover`, a menu, any element in
 * the platform's popover top layer.
 *
 * A popover leaves Escape to the platform, which closes it as the keystroke's default action, so an
 * app chord on bare Escape has to stand down while one is up: cancelling the keystroke would cancel
 * the close as well, and whatever the chord did would happen under a popover that stays open. Asked
 * of the live DOM for the reason {@link isModalOpen} is.
 */
export function isPopoverOpen(): boolean {
  return document.querySelector(":popover-open") !== null;
}

/*
 * `showDialog` was here, with `openOverlaySlot`, `focusOverlay`, `focusablesIn` and
 * `BODY_FOCUSABLE` under it — and all five are GONE together.
 *
 * It was the last bespoke-body path: a caller handed it a lit template, usually an
 * `sp-dialog-wrapper` it had written itself, and this module wrapped the machinery a hand-written
 * dialog needs around it — a slot with a region id, `role="dialog"` and `aria-modal`, an accessible
 * name scraped off the wrapper's `headline` after the render, a deferred focus move into the body
 * or the wrapper's shadow-root buttons, an Escape that had to be translated into the wrapper's own
 * `close` event, and a focus restore on the way out. Every line of that existed because the body
 * was arbitrary markup rather than a dialog element.
 *
 * `surfaces/dialog.jxn` is a `jx-dialog`, and the platform's `<dialog>` owns modality, the
 * backdrop, Escape, the initial focus and the focus restore. So the machinery is not reimplemented
 * anywhere — it is not needed. The last caller, `editor/shortcuts.ts`'s "where should this project
 * open" question, was a three-way confirm all along and calls `openDialogSurface` directly
 * (studio-ui-guidelines.md §12.5); `showConfirmDialog`, `showSaveDiscardDialog` and
 * `showPromptDialog` below are the three named questions, and they go through the same document.
 *
 * A body that is genuinely richer than a sentence is an ISLAND, not a new dialog: `message` accepts
 * a lit template and `messageOptions` renders it into the document's `[part="island"]`
 * (studio-ui-guidelines.md §9.4).
 */

/** The labels and tone of {@link showConfirmDialog}'s buttons. */
export interface ConfirmDialogOptions {
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** Draw a body under the message, such as the list of what the answer is about. */
  island?: (host: HTMLElement) => void;
}

/**
 * Show a confirm/cancel dialog. Returns true if confirmed, false otherwise.
 *
 * With a `secondaryLabel` it asks a three-way question, and a press of that button resolves
 * `"secondary"`: the save conflict's Keep Mine / Take Disk Copy / Compare (`project-state.md`
 * §6.1). Cancel and a dismissal both resolve `false`, so the cancel button names the choice that
 * writes nothing.
 */
export function showConfirmDialog(
  headline: string,
  message: string | TemplateResult,
  opts?: ConfirmDialogOptions,
): Promise<boolean>;
export function showConfirmDialog(
  headline: string,
  message: string | TemplateResult,
  opts: ConfirmDialogOptions & { secondaryLabel: string },
): Promise<boolean | "secondary">;
export function showConfirmDialog(
  headline: string,
  message: string | TemplateResult,
  opts: ConfirmDialogOptions & { secondaryLabel?: string } = {},
): Promise<boolean | "secondary"> {
  const { confirmLabel = "Confirm", cancelLabel = "Cancel", destructive = false } = opts;
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: boolean | "secondary") => {
      if (settled) {
        return;
      }
      settled = true;
      handle.close();
      resolve(value);
    };
    const handle = openDialogSurface({
      cancelLabel,
      confirmLabel,
      destructive,
      headline,
      layer: layerHost("dialog"),
      ...messageOptions(message),
      ...(opts.island && { island: opts.island }),
      onCancel: () => done(false),
      onClosed: () => done(false),
      onConfirm: () => done(true),
      ...(opts.secondaryLabel !== undefined && {
        onSecondary: () => done("secondary"),
        secondaryLabel: opts.secondaryLabel,
      }),
    });
  });
}

/**
 * Show an acknowledge-only dialog: a headline, the explanation, one OK button. For a failure the
 * user must see to know why what they asked for did not happen, where a toast or a Problems row is
 * easy to miss. Resolves when it closes, however it closes.
 */
export function showAlertDialog(
  headline: string,
  message: string | TemplateResult,
  opts: { okLabel?: string } = {},
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) {
        return;
      }
      settled = true;
      handle.close();
      resolve();
    };
    const handle = openDialogSurface({
      // The empty string takes the Cancel button away (`DialogSurfacePatch.secondaryLabel` rule).
      cancelLabel: "",
      confirmLabel: opts.okLabel ?? "OK",
      destructive: false,
      headline,
      layer: layerHost("dialog"),
      ...messageOptions(message),
      onCancel: done,
      onClosed: done,
      onConfirm: done,
    });
  });
}

/** The answer a Save / Discard / Cancel dialog resolves to. */
export type SaveDiscardChoice = "save" | "discard" | "cancel";

/**
 * Show a three-way Save / Discard / Cancel dialog. Resolves "save", "discard", or "cancel"
 * (dismiss/close counts as cancel).
 *
 * @param {string} headline
 * @param {string | import("lit-html").TemplateResult} message
 * @param {{ saveLabel?: string; discardLabel?: string; cancelLabel?: string }} [opts]
 * @returns {Promise<SaveDiscardChoice>}
 */
export function showSaveDiscardDialog(
  headline: string,
  message: string | TemplateResult,
  opts: {
    saveLabel?: string;
    discardLabel?: string;
    cancelLabel?: string;
  } = {},
): Promise<SaveDiscardChoice> {
  const { saveLabel = "Save", discardLabel = "Discard", cancelLabel = "Cancel" } = opts;
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: SaveDiscardChoice) => {
      if (settled) {
        return;
      }
      settled = true;
      handle.close();
      resolve(value);
    };
    const handle = openDialogSurface({
      cancelLabel,
      confirmLabel: saveLabel,
      headline,
      layer: layerHost("dialog"),
      ...messageOptions(message),
      onCancel: () => done("cancel"),
      onClosed: () => done("cancel"),
      onConfirm: () => done("save"),
      onSecondary: () => done("discard"),
      secondaryLabel: discardLabel,
    });
  });
}

/**
 * A message as the surface takes it: a sentence, or a lit template rendered into the document's
 * island once the element is ready — the island rule of studio-ui-guidelines.md §9.4.
 */
function messageOptions(
  message: string | TemplateResult,
): Pick<DialogSurfaceOptions, "message" | "island"> {
  if (isString(message)) {
    return { message };
  }
  return {
    island: (host) => {
      render(message, host);
    },
  };
}

/**
 * A picker rendered above the field, whose selection the dialog OWNS.
 *
 * Owned, not merely displayed: the choice reaches `validate` as its second argument, and picking a
 * row re-runs it. That is the whole reason this lives here rather than being smuggled in through
 * `message` — `check` and `rerender` are private to {@link showPromptDialog}, so a caller-built
 * control could change the selection but could never make the field's refusal catch up with it. The
 * New File dialog's format picker is exactly that case: switching from Markdown to JSON changes
 * whether the typed name is already taken, with no keystroke to notice.
 */
/** One option of a prompt's choice, as a caller lists them. */
export interface ChoiceOption {
  value: string;
  label: string;
  /**
   * Set a sentinel row apart from the ones before it. Kept for callers; `jx-select` draws a
   * delimiter for a GROUP, which carries a heading, and this is a bare rule between two rows of one
   * list — so nothing draws it yet and `files.ts`'s "Other…" row reads as an ordinary row.
   */
  dividerBefore?: boolean;
}

export interface PromptChoice {
  /** Label above the picker. */
  label: string;
  /**
   * The rows, re-read on EVERY render rather than captured once. A snapshot taken when the options
   * object is built freezes a list the project can still be loading — the same defect
   * `content/entry-commands.ts`'s `derivedEnumProperty` exists to prevent one layer up.
   */
  options: () => readonly ChoiceOption[];
  /** Which row starts selected. */
  initial: string;
  /** Told what was picked, for a caller keeping its own derived state. */
  onChange?: (next: string) => void;
}

/** Options accepted by {@link showPromptDialog}. */
export interface PromptDialogOptions {
  /** Label on the confirming button. */
  confirmLabel?: string;
  /** Label on the dismissing button. */
  cancelLabel?: string;
  /** Explanatory copy rendered above the text field. */
  message?: string | TemplateResult;
  /** Placeholder shown while the field is empty. Read on every render, so it may follow the choice. */
  placeholder?: string | (() => string);
  /** How much of the pre-filled value to select once the field takes focus. */
  select?: SelectionExtent;
  /**
   * Validate the raw field value. Return an empty string when valid, or a message to show as
   * negative help text (which also blocks confirmation). Defaults to "must not be blank".
   *
   * `chosen` is the {@link PromptChoice} selection, or `""` when the dialog offers no choice.
   */
  validate?: (value: string, chosen: string) => string;
  /** Pre-filled value. */
  value?: string;
  /** A picker above the field whose selection this dialog owns. */
  choice?: PromptChoice;
  /**
   * Make the field a paste box: several lines, Enter inserts one rather than confirming.
   *
   * This is still `showPromptDialog` and not a second dialog. A redirects import is one value the
   * author pastes and one answer they give, which is exactly what this flow is; what it needed was
   * a field tall enough to read the value back in, and that is a property of the field.
   */
  multiline?: boolean;
  /** How many lines a multiline field opens at. */
  rows?: string;
  /** Monospaced, for a format whose columns line up in the file it was copied from. */
  mono?: boolean;
  /** The dialog's width — a paste box wants more than a name does. */
  size?: DialogSize;
}

/**
 * Show a single-field text-entry dialog — the in-app replacement for `window.prompt()`.
 *
 * Resolves the trimmed value, or `null` when cancelled/dismissed. Confirming with an invalid value
 * keeps the dialog open and surfaces the validation message as negative help text.
 *
 * @param {string} headline
 * @param {PromptDialogOptions} [opts]
 * @returns {Promise<string | null>}
 */
export function showPromptDialog(
  headline: string,
  opts: PromptDialogOptions = {},
): Promise<string | null> {
  const {
    cancelLabel = "Cancel",
    choice,
    confirmLabel = "OK",
    message,
    mono = false,
    multiline = false,
    placeholder = "",
    rows = "3",
    select = "all",
    size,
    validate,
    value: initialValue = "",
  } = opts;

  const check = (candidate: string) =>
    validate ? validate(candidate, chosen) : candidate.trim() ? "" : "Enter a value.";

  let value = initialValue;
  let chosen = choice?.initial ?? "";
  let error = "";
  /*
   * Whether the reader has typed yet.
   *
   * A dialog opens with a valid prefill and NO error, and picking a format must not be the thing
   * that first paints one under a field nobody has touched — "untitled" is not yet a mistake. So a
   * pick refreshes an error that is already showing and never mints the first one; the confirm
   * still refuses, because `confirm()` runs `check` unconditionally.
   */
  let touched = false;
  const placeholderNow = () => (isFunction(placeholder) ? placeholder() : placeholder);
  const optionsNow = (): SurfaceOption[] =>
    choice ? choice.options().map((option) => ({ label: option.label, value: option.value })) : [];

  return new Promise((resolve) => {
    let settled = false;
    const done = (result: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      handle.close();
      resolve(result);
    };
    const showError = (next: string) => {
      error = next;
      handle.update({ error, invalid: error !== "" });
    };
    const surfaceOptions: DialogSurfaceOptions = {
      cancelLabel,
      confirmLabel,
      headline,
      layer: layerHost("dialog"),
      onCancel: () => done(null),
      onClosed: () => done(null),
      onConfirm: () => {
        const refused = check(value);
        if (refused) {
          showError(refused);
          return;
        }
        done(value.trim());
      },
      onInput: (next) => {
        touched = true;
        value = next;
        const candidate = check(value);
        // Only a CHANGED verdict repaints the message; a keystroke inside a valid value is silent.
        if (candidate !== error) {
          showError(candidate);
        }
      },
      /*
       * A pick refreshes UNCONDITIONALLY: it can change the placeholder, the selected option, and
       * — for the New File dialog — whether the composed filename is already taken, all with the
       * error text unchanged.
       */
      onPick: (next) => {
        chosen = next;
        choice?.onChange?.(next);
        const candidate = check(value);
        error = touched || error ? candidate : "";
        handle.update({
          chosen,
          error,
          invalid: error !== "",
          options: optionsNow(),
          placeholder: placeholderNow(),
        });
      },
    };
    if (message !== undefined) {
      Object.assign(surfaceOptions, messageOptions(message));
    }
    if (choice) {
      surfaceOptions.choice = { chosen, label: choice.label, options: optionsNow() };
    }
    surfaceOptions.field = { mono, multiline, placeholder: placeholderNow(), rows, select, value };
    if (size !== undefined) {
      surfaceOptions.size = size;
    }
    const handle = openDialogSurface(surfaceOptions);
  });
}

const _namedSlots = new Map<string, HTMLElement>();

/**
 * Get or create a named slot in a layer. Useful for persistent popovers like the zoom indicator.
 *
 * The `${layer}:${id}` key this already builds IS the slot's region: it is stamped as
 * `overlay.<instance>:<id>`, so naming a slot names its region and every persistent overlay becomes
 * addressable for free. That also settles a latent ambiguity — two open popovers used to be
 * indistinguishable to anything matching on `sp-popover[open]`, and each now answers to its own
 * id.
 *
 * A popover-layer slot asked for with an `opener` inside an open `jx-dialog` is mounted in that
 * dialog's `[part="overlay-slot"]`, because a modal makes everything outside its own subtree inert
 * and neither the top layer nor a popover's `source` changes that (specs/ui.md section 6). A cached
 * slot that left the document with its dialog is replaced, and a connected one moves to the
 * container asked for.
 *
 * @param {LayerKind} layer
 * @param {string} id
 * @param {{ opener?: Element | null }} [options]
 * @returns {HTMLElement}
 */
export function getLayerSlot(
  layer: LayerKind,
  id: string,
  options: { opener?: Element | null } = {},
) {
  const key = `${layer}:${id}`;
  const container = (layer === "popover" && overlaySlotFor(options.opener)) || layerHost(layer);
  let slot = _namedSlots.get(key);
  if (slot?.isConnected) {
    if (slot.parentElement !== container) {
      container.append(slot);
    }
    return slot;
  }

  slot = document.createElement("div");
  slot.style.pointerEvents = "auto";
  slot.setAttribute(REGION_ATTR, overlayRegion(layer, id));
  container.append(slot);
  _namedSlots.set(key, slot);
  return slot;
}

/**
 * Clear a named layer slot (remove from DOM and map).
 *
 * @param {LayerKind} layer
 * @param {string} id
 */
export function clearLayerSlot(layer: LayerKind, id: string) {
  const key = `${layer}:${id}`;
  const slot = _namedSlots.get(key);
  if (slot) {
    render(nothing, slot);
    slot.remove();
    _namedSlots.delete(key);
  }
}

// ─── The toast host — the fourth layer ───────────────────────────────────────

/**
 * How long a toast is settling into place, in ms. It covers `jx-toast`'s `--jx-dur-1` entry
 * transition (`@starting-style`), and a test pins it to at least that duration.
 *
 * Published to {@link overlayIdleBlockers} rather than kept private, because "the shell has stopped
 * moving" is a question `services/idle.ts` answers on behalf of the screenshot runner and the
 * verify skill, and a toast sliding in is exactly the half-painted frame a capture must not catch.
 */
export const TOAST_ENTER_MS = 180;

/** The kit's `jx-toast` variants, each an accent and a glyph. */
type ToastVariant = "positive" | "info" | "warning" | "negative";

/** Severity → the kit's `jx-toast` variant, which picks its accent and glyph. */
const TOAST_VARIANT: Readonly<Record<Severity, ToastVariant>> = {
  error: "negative",
  info: "info",
  success: "positive",
  warn: "warning",
};

let _toastScope: EffectScope | null = null;
/** Entry timers belong to the live toast rows, independently of their rest times. */
const _toastEntering = new Map<string, ReturnType<typeof setTimeout>>();
/** Toast ids whose settle window has already been armed, so a resting toast never re-arms one. */
const _toastSettled = new Set<string>();

/**
 * Whether the reader has asked for less movement.
 *
 * Read per call rather than cached: motion is not among the three things §13.5 lets `?automation=1`
 * change, so the app must HONOUR this rather than have the runner inject a freeze stylesheet, which
 * means the answer has to be able to change.
 */
function reducedMotion(): boolean {
  // A realm without `matchMedia` (a bare test runtime) has no preference to honour.
  if (!("matchMedia" in globalThis)) {
    return false;
  }
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * **One of the three exceptions §13.5 lists** — behaviour that differs under `?automation=1` beyond
 * installing the hook, pinning the clock and selecting a profile. The other two are both refusals
 * to touch the project on disk: `packages/ensure-deps.ts` declines to run an install, and
 * `packages/jxsuite-update.ts` declines to prompt for a dependency update. This one is the only
 * exception that changes what a picture SHOWS rather than what it avoids doing.
 *
 * A toast is the single surface in the app whose lifetime is a TIMER rather than a state. Every
 * other surface a shot can photograph is there because the app is in a state, and it stays there
 * until a command changes it; a toast retires itself between the step that raised it and the frame
 * that captures it, so a shot of one is a race the manifest has no way to express. Holding it open
 * is the smaller lie: the picture then shows a toast that a human reader would also have seen, for
 * as long as they cared to look, instead of showing the toast that happened to still be there.
 *
 * The gate is re-derived from `location.search` rather than imported from `services/automation.ts`
 * deliberately: the scripting surface must stay out of the desktop and cloud bundles (no spec
 * states it and `check-bundle-budget.ts` does not assert it yet), and importing it from a module
 * every layer pulls in would ship it everywhere. One line of duplication, on purpose.
 */
export function toastsAreHeld(): boolean {
  try {
    return new URLSearchParams(globalThis.location.search).get("automation") === "1";
  } catch {
    // Intentionally ignored: no location (a bare test realm) means no automation.
    return false;
  }
}

/**
 * What is still moving in the overlay layers, as `services/idle.ts` phrases it.
 *
 * Empty when every toast has settled — a RESTING toast is not a blocker, which is the property that
 * lets {@link toastsAreHeld} hold one open forever without `probeIdle()` waiting forever with it.
 */
export function overlayIdleBlockers(): readonly string[] {
  return [..._toastEntering.keys()].map((id) => `overlay: toast ${id} settling in`);
}

function cancelSettle(id: string): void {
  const timer = _toastEntering.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    _toastEntering.delete(id);
  }
}

/** Take a toast away: its settle window ends with it, and the store drops the record. */
function retireToast(id: string): void {
  cancelSettle(id);
  dismiss(id);
}

/**
 * Give a newly-arrived toast its settle window, the account `overlayIdleBlockers` reads. The rest
 * period is the element's own clock (`timeout`), not a timer here.
 */
function trackSettle({ id }: Notification): void {
  if (_toastSettled.has(id)) {
    return;
  }
  _toastSettled.add(id);
  const settle = reducedMotion() ? 0 : TOAST_ENTER_MS;
  if (settle > 0) {
    _toastEntering.set(
      id,
      setTimeout(() => _toastEntering.delete(id), settle),
    );
  }
}

/** One toast, as `surfaces/toasts.jxn` draws it. */
export interface ToastProjection {
  id: string;
  /** The kit's `jx-toast` variant for the record's severity. */
  variant: ToastVariant;
  /**
   * The rest time in ms handed to the element's clock; 0 is sticky (and every toast under
   * automation).
   */
  timeout: number;
  message: string;
  hasAction: boolean;
  /** The recovery command's title, so the button says what it does rather than "Retry". */
  actionLabel: string;
  actionDisabled: boolean;
  /** The command's tooltip: its title, or its title with the reason it is off. */
  actionTitle: string;
  /** Why the button is off, or "" while it may run. */
  actionHint: string;
}

interface ToastScope {
  toasts: ToastProjection[];
  runAction: (id: string) => void;
  closed: (id: string) => void;
}

registerSurface("toasts", toastsDoc);

let _toastState: ToastScope | null = null;
let _toastMount: Promise<SurfaceHandle> | null = null;
let _toastHandle: SurfaceHandle | null = null;

/** The toast surface's scope: the projected rows, and the two things a row can ask the host to do. */
function toastScope(): ToastScope {
  _toastState ??= reactive<ToastScope>({
    closed: (id) => {
      retireToast(id);
    },
    runAction: (id) => {
      const record = toasts.find((candidate) => candidate.id === id);
      const registry = activeRegistry();
      if (!record?.action || !registry) {
        return;
      }
      // The click then bubbles to the toast's action slot, which closes it, so the toast is gone
      // By the time the action refuses: the refusal has to land somewhere the Person can still
      // Read it, which is Problems, through `commands/run-reported.ts`.
      void runReported(registry, record.action, record.actionArgs, "Notifications");
    },
    toasts: [],
  });
  return _toastState;
}

/**
 * Project one record: the recovery button is a COMMAND, so its label, its gate and its reason all
 * come off the record — an unregistered or hidden command renders no button, which is what lets a
 * call site name a capability that lands next phase without shipping a dead control meanwhile.
 */
function projectToast(record: Notification): ToastProjection {
  const registry = record.action === undefined ? null : activeRegistry();
  const id = record.action;
  // `get` before `isVisible`: an id the registry has never seen is a button that never was, not
  // A question it can answer.
  const known = registry && id !== undefined ? registry.get(id) : undefined;
  const command = known && id !== undefined && registry!.isVisible(id) ? known : null;
  const reason = command && id !== undefined ? registry!.disabledReason(id) : undefined;
  return {
    actionDisabled: reason !== undefined,
    actionHint:
      command === null || reason === undefined ? "" : `${command.title} — requires ${reason}`,
    actionLabel: command?.title ?? "",
    actionTitle:
      command === null
        ? ""
        : reason === undefined
          ? command.title
          : `${command.title} — requires ${reason}`,
    hasAction: command !== null,
    id: record.id,
    message: record.message,
    timeout: toastsAreHeld() ? 0 : (record.timeoutMs ?? 0),
    variant: TOAST_VARIANT[record.severity],
  };
}

/**
 * Mount the toast host: the surface into the toast layer, and one effect that keeps its rows and
 * the records' timers in step with `notify()`'s list.
 */
export function mountToastHost(): void {
  unmountToastHost();
  if (!_toastLayer) {
    return;
  }
  _toastScope = effectScope();
  _toastScope.run(() => {
    effect(() => {
      void toasts.length;
      void activeRegistry();
      const live = new Set<string>();
      for (const record of toasts) {
        live.add(record.id);
        trackSettle(record);
      }
      for (const id of _toastSettled) {
        if (!live.has(id)) {
          // Key replacement, eviction and direct dismissal bypass the element's close event.
          cancelSettle(id);
          _toastSettled.delete(id);
        }
      }
      toastScope().toasts = toasts.map((record) => projectToast(record));
    });
  });
  _toastMount = mountSurface("toasts", toastScope(), _toastLayer);
  void _toastMount.then((handle) => {
    _toastHandle = handle;
  });
}

export function unmountToastHost(): void {
  _toastScope?.stop();
  _toastScope = null;
  for (const id of _toastEntering.keys()) {
    cancelSettle(id);
  }
  _toastSettled.clear();
  const pending = _toastMount;
  _toastMount = null;
  if (_toastHandle) {
    _toastHandle.dispose();
    _toastHandle = null;
  } else if (pending) {
    void pending.then((handle) => handle.dispose());
  }
  _toastState = null;
}

/**
 * Move focus to the first control in the toast stack (`view.focusNotifications`). False when there
 * is no stack mounted or nothing in it to focus.
 */
export function focusToastStack(): boolean {
  const host = _toastLayer?.querySelector<HTMLElement>("jx-toast-host");
  return host ? focusStack(host) : false;
}

/** Whether a key event's target sits inside the toast layer. */
export function inToastLayer(target: EventTarget | null): boolean {
  return target instanceof Node && _toastLayer !== null && _toastLayer.contains(target);
}
