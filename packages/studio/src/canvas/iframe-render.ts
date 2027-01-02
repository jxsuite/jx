/// <reference lib="dom" />
/**
 * In-iframe render core — turns a fully-resolved document into live DOM via @jxsuite/runtime,
 * stamping `data-jx-path` so the editor can map nodes back to document paths across the frame
 * boundary. The parent does the heavy resolution (layout distribution, site-context, `$head`,
 * components, edit-mode transforms) and posts the result; this core stays dependency-light
 * (runtime
 *
 * - Reactivity + the pure path-mapping helpers) so the iframe bundle is small.
 *
 * Because the iframe is served from the real project origin, the runtime's verbatim
 * `el.setAttribute("src", "/images/foo.jpg")` resolves natively — the fix that motivated the whole
 * migration, with no data: URL rewriting.
 */

import {
  buildScope,
  canvasStyleValue,
  defineElement,
  prepareBodies,
  renderNode,
  runScoped,
  setCanvasAssetResolver,
  setCanvasDelinkAnchors,
  setCanvasDelinkCommands,
  setCanvasDelinkPopovers,
  setCanvasLightComponents,
  setCanvasViewportTranspose,
  setDocumentParser,
  setProjectFormulas,
  setRootMedia,
  setRemoteLookupHandler,
  setResolveLocale,
  setSkipAutoRequests,
  setSkipServerFunctions,
  setStampPropBindings,
} from "@jxsuite/runtime";
import type { RemoteLookupHandler } from "@jxsuite/runtime";
import { resolveAssetRef } from "./asset-resolve";
import { fillPreviewImages } from "./preview-placeholder";
import { ROW_ATTR, classifyRenderNode, jxPathSelector, serializeJxPath } from "./path-mapping";
import {
  ROWS_MORE_ATTR,
  TEMPLATE_ROW_ATTR,
  isActiveRow,
  newDrawnState,
  newRowView,
  rowHooks,
  syncRows,
} from "./iframe-rows";
/* No cycle: `iframe-position.ts` imports only `path-mapping` and a type. It already owns the
   stamped-attribute lookup, escaping included, so a second query built here would be a second
   answer to "which element is this path". */
import { elementForPath } from "./iframe-position";
import type { AssetContext } from "./asset-resolve";
import { SITE_STYLE_ID, buildSiteStyleCSS } from "@jxsuite/site/site-style";
import type { BindingDisplay, CanvasMode, WireDiffMarks, WireLocale } from "./iframe-protocol";
import { isNonNullObject, isRef, isString, isTemplateString } from "@jxsuite/schema/guards";
import { isTextRun, tagMarkOf } from "../utils/edit-display";
import { STATUS_ATTR, STATUS_NOTE_ATTR } from "./iframe-remote";
import type { JxDocument, JxElement, JxStateDefinition, JxStyle } from "@jxsuite/schema/types";
import type { PathMapCtx } from "./path-mapping";
import type { RowHooks, RowView } from "./iframe-rows";
import type { JxContext, JxScope } from "@jxsuite/runtime/types";
import { parseDocumentText } from "./document-parser";
import type { ColorScheme } from "@jxsuite/runtime/css";

/**
 * The retained render context a full render leaves behind so the surgical patcher can re-render an
 * individual subtree (insert/replace/attr edits) with the SAME scope, doc base, path mapping, and
 * mode — making a patched subtree indistinguishable from a full re-render.
 */
export interface IframeRenderCtx {
  /** The `$defs` scope built for the document (resolves `$ref`/state/`$media` bindings). */
  defs: Awaited<ReturnType<typeof buildScope>>;
  docBase: string;
  mapperCtx: PathMapCtx;
  mode: CanvasMode;
  /** The render's repeater rows: the active row of each, and each drawn node's own scope. */
  rows: RowView;
  /** The list hooks the render was drawn with, for a subtree drawn again that holds a repeater. */
  hooks: RowHooks;
}

/**
 * The mount context a canvas render hands the runtime. `renderNode` reads it for one thing, the
 * base a `$switch` case that is another document resolves against (spec.md §14.1); without it the
 * runtime falls back to the page's own address, which in the frame is the Studio bundle's and never
 * the document's.
 */
export function frameContext(docBase: string): JxContext {
  return { base: docBase, media: null, root: null };
}

export interface RenderHandle {
  /** Stop the render's reactive effect scope (call before re-rendering to avoid effect leaks). */
  dispose: () => void;
  /** Context for surgical subtree re-renders against this generation's scope/mapping. */
  ctx: IframeRenderCtx;
}

/** Id of the sheet that labels a component the document names and this realm could not define. */
export const MISSING_COMPONENT_STYLE_ID = "jx-canvas-missing-components";

/** The file name of a reference, without its extension: how Studio names a component. */
function tagOfRef(ref: string): string {
  const [file = "", tag] = ref.split("#");
  return tag ?? file.slice(file.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
}

/**
 * Label every instance of a component that could not be defined. Such an element draws only its
 * slotted content, so without this a deleted component leaves no trace on the page. The failure may
 * be a dependency's: a component that imports a deleted one is named too, with the file that is
 * gone. `:not(:defined)` drops the label by itself if the definition arrives later.
 */
function labelMissingComponent(ref: string, reason: string): void {
  const tag = tagOfRef(ref);
  if (!/^[a-z][.0-9_a-z]*-[-.0-9_a-z]*$/.test(tag) || customElements.get(tag)) {
    return;
  }
  const failed = /failed to fetch (\S+) \(404\)/.exec(reason)?.[1];
  const missing = failed === undefined ? "" : tagOfRef(failed);
  let message = `Component could not load: ${tag}`;
  const [file = ""] = ref.split("#");
  if (missing === tagOfRef(file)) {
    message = `Missing component: ${tag}`;
  } else if (/^[-.0-9_a-z]+$/.test(missing)) {
    message = `Component could not load: ${tag} (missing ${missing})`;
  }
  let style = document.head.querySelector(`#${MISSING_COMPONENT_STYLE_ID}`);
  if (!style) {
    style = document.createElement("style");
    style.id = MISSING_COMPONENT_STYLE_ID;
    document.head.append(style);
  }
  const selector = `${tag.replaceAll(".", String.raw`\.`)}:not(:defined)`;
  if (`\n${style.textContent}`.includes(`\n${selector}{`)) {
    return;
  }
  style.textContent += `${selector}{display:block}\n${selector}::before{content:"${message}";display:block;margin:4px 0;padding:8px 12px;border:1px dashed currentColor;font:13px/1.4 system-ui,sans-serif}\n`;
}

/**
 * Register the document's `$elements` (components) in this iframe realm so the runtime can render
 * them.
 */
export async function registerElements(doc: JxDocument, docBase: string): Promise<void> {
  const elements = doc.$elements;
  if (!Array.isArray(elements)) {
    return;
  }
  // Register in parallel, each guarded by a timeout so one slow/hanging component can't block the
  // Whole render (the document still renders; the unresolved tag just stays inert).
  await Promise.all(
    elements.map(async (entry) => {
      const task = (async () => {
        if (isString(entry)) {
          const specifier =
            entry.startsWith("/") || entry.startsWith(".") ? entry : `/node_modules/${entry}`;
          await import(specifier);
        } else if (isNonNullObject(entry) && "$ref" in entry) {
          await defineElement(new URL(String(entry.$ref), docBase).href);
        } else if (isNonNullObject(entry)) {
          /* SAFETY: an `$elements` entry that is neither a specifier nor a `$ref` is an inline
           * component definition by the schema (JxDocument is JxElement with a literal tagName).
           * A malformed one throws inside this task, which the race below catches and logs. */
          await defineElement(entry as JxDocument, docBase);
        }
      })();
      try {
        await Promise.race([
          task,
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error("register timeout")), 5000);
          }),
        ]);
      } catch (error) {
        console.warn("iframe canvas: failed to register element", JSON.stringify(entry), error);
        if (isNonNullObject(entry) && "$ref" in entry) {
          labelMissingComponent(String(entry.$ref), String(error));
        }
      }
    }),
  );
}

/** Id of the injected design/edit-mode canvas stylesheet (placeholder affordances). */
export const EDIT_PLACEHOLDER_STYLE_ID = "jx-canvas-edit-css";

/**
 * An `<img>` that names no source at all. It fires no `error`, so no listener ever marks it: the
 * edit stylesheet finds it by this selector and draws the image placeholder (studio.md §4.5).
 */
export const MISSING_IMAGE_SELECTOR =
  'img:not([src]):not([srcset]):not(picture > img),img[src=""]:not([srcset]):not(picture > img)';

/**
 * A `<slot>` with nothing in it, as the author's own document draws it: a template or component
 * open on its own. Without a mark it has no size, so a new template is a blank canvas.
 */
export const EMPTY_SLOT_SELECTOR = "slot[data-jx-path]:empty";

/**
 * The design/edit-mode canvas CSS, ported from the parent editor stylesheet (index.html) with
 * iframe-safe fallbacks — the parent theme variables (--fg-dim/--radius/--accent) don't exist in
 * the iframe document. The placeholder CLASSES are stamped by prepareForEditMode (parent-side
 * resolution + surgical subtree renders), so the stylebook never matches these rules — but the
 * sheet is still removed there (belt and braces). The `[data-jx-active-block]` hint marks the
 * caret's empty paragraph (e.g. right after an Enter split) and advertises the slash menu.
 *
 * `.empty-text-placeholder` is gated on emptiness IN THE DOM because a CLASS cannot tell the truth
 * about a block the author is typing in. The class is stamped from the document, and the first
 * thing typed into an empty block reaches the DOM natively — the model learns of it a commit tick
 * later, and that patch comes back as an ECHO, which `applyIframePatch` deliberately does not
 * re-render (it would destroy the caret). So the class outlived its own meaning, and "Click here to
 * add text..." sat beside the text you had just typed until the next full render. The class now
 * selects WHICH affordance; the DOM answers whether the block is empty.
 *
 * "Empty" is `:empty` OR a lone `<br>`, because emptying a block by editing does not leave it
 * `:empty`: the engine drops in a filler `<br>` to keep the line visible (Chrome 151, verified —
 * `execCommand("delete")` over a `<p>`'s whole content leaves `<p><br></p>`). Without that arm the
 * affordance would go dark exactly when the block became empty again.
 *
 * `:not([data-jx-active-block])` keeps the slash hint winning on an empty block that HAS the caret:
 * both rules match the same element, and the emptiness test broke the specificity tie that used to
 * decide it by source order.
 *
 * The image placeholder is drawn for the class `installCanvasImageRetry` puts on an image that
 * settled broken, AND for an image with no source at all, by selector: an `<img>` with no `src`
 * attribute fires no `error`, so nothing would ever mark it, and it measures nothing. That is what
 * a row-bound `src` leaves when its repeater has no row to read (studio.md §4.5). An image inside a
 * `<picture>` takes its source from the `<source>` beside it and is left alone.
 */
/*
 * NOTE: this is a template literal, so a BACKTICK anywhere inside — including in a CSS comment —
 * ends the string and produces a syntax error several lines later. Quote property names bare.
 */
export const EDIT_PLACEHOLDER_CSS = `
.empty-media-placeholder,
${MISSING_IMAGE_SELECTOR} {
  display: inline-block;
  min-width: 120px;
  min-height: 80px;
  border: 1px dashed color-mix(in srgb, #808080 30%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, #808080 5%, transparent)
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40' fill='none'%3E%3Crect x='4' y='8' width='32' height='24' rx='2' stroke='%23808080' stroke-opacity='.4' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='16' r='3' stroke='%23808080' stroke-opacity='.4' stroke-width='1.5'/%3E%3Cpath d='M8 28l8-8 5 5 4-4 7 7' stroke='%23808080' stroke-opacity='.4' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")
    center / 40px no-repeat;
  color: transparent;
  font-size: 0;
  overflow: hidden;
}
${EMPTY_SLOT_SELECTOR} {
  display: block;
  min-height: 48px;
  padding: 12px;
  border: 1px dashed color-mix(in srgb, #808080 45%, transparent);
  border-radius: 4px;
}
${EMPTY_SLOT_SELECTOR}::after {
  content: "Slot: content goes here";
  color: color-mix(in srgb, #808080 70%, transparent);
  font: italic 13px/1.4 system-ui, sans-serif;
  pointer-events: none;
}
${EMPTY_SLOT_SELECTOR}[name]::after {
  content: "Slot " attr(name) ": content goes here";
}
.empty-text-placeholder:is(:empty, :has(> br:only-child)):not([data-jx-active-block]):not([contenteditable])::after {
  content: "Click here to add text...";
  color: color-mix(in srgb, #808080 40%, transparent);
  font-style: italic;
  font-size: 13px;
  pointer-events: none;
}
.empty-container-placeholder {
  border: 1px dashed color-mix(in srgb, #808080 25%, transparent);
  border-radius: 4px;
  min-height: 32px;
  position: relative;
}
.empty-container-placeholder::after {
  content: "Drag elements here...";
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: color-mix(in srgb, #808080 40%, transparent);
  font-style: italic;
  font-size: 11px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  pointer-events: none;
  white-space: nowrap;
}
[data-jx-active-block]:is(:empty, :has(> br:only-child))::after {
  content: "Type / for commands";
  color: color-mix(in srgb, #808080 40%, transparent);
  font-style: italic;
  font-size: 13px;
  pointer-events: none;
}
[data-jx-bound-prop]:hover {
  cursor: text;
  outline: 1px dashed color-mix(in srgb, #808080 40%, transparent);
  outline-offset: 1px;
}
[data-jx-bound-prop]:empty:not([contenteditable="plaintext-only"]):not([contenteditable="true"])::after {
  content: "Empty \\2014  click to edit";
  color: color-mix(in srgb, #808080 40%, transparent);
  font-style: italic;
  font-size: 13px;
  pointer-events: none;
}
[data-jx-layout-region] {
  position: relative;
  opacity: 0.5;
  transition: opacity 120ms ease;
}
[data-jx-layout-region]:hover {
  opacity: 0.85;
  outline: 1px dashed color-mix(in srgb, #808080 55%, transparent);
  outline-offset: -1px;
}
[data-jx-layout-region] [data-jx-layout-region] {
  opacity: 1;
}
[data-jx-layout-region]::before {
  content: "LAYOUT \\00B7 " attr(data-jx-layout-file);
  white-space: nowrap;
  position: absolute;
  top: 0;
  left: 0;
  z-index: 2;
  padding: 1px 5px;
  border-radius: 0 0 3px 0;
  background: color-mix(in srgb, #808080 78%, transparent);
  color: #fff;
  font: 700 9px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.08em;
  pointer-events: none;
}
[data-jx-layout-region] [data-jx-layout-region]::before {
  content: none;
}
[data-jx-layout-region][data-jx-layout-file^="pages/"] {
  opacity: 1;
}
[data-jx-layout-region][data-jx-layout-file^="pages/"]::before {
  content: none;
}
[data-jx-entry-field] {
  cursor: text;
}
[data-jx-entry-field]:hover {
  outline: 1px dashed color-mix(in srgb, #808080 40%, transparent);
  outline-offset: 1px;
}
[data-jx-entry-media] img, img[data-jx-entry-media] {
  cursor: pointer;
}
[data-jx-entry-media] img:hover, img[data-jx-entry-media]:hover {
  outline: 2px dashed var(--jx-canvas-binding, #7c3aed);
  outline-offset: -2px;
}
data[data-jx-tag]:empty::before {
  content: attr(data-jx-tag-label);
  opacity: 0.45;
  font-style: italic;
}
[data-jx-active-block] data[data-jx-tag]:not(:has(> *)) {
  border-radius: 0.25em;
  background: color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 14%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 45%, transparent);
  cursor: pointer;
}
[data-jx-active-block] data[data-jx-tag]:not(:has(> *))::before {
  content: attr(data-jx-tag-label);
  margin-inline: 0.3em 0.4em;
  color: var(--jx-canvas-binding, #7c3aed);
  font: 600 0.62em/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-style: normal;
  letter-spacing: 0.02em;
  text-transform: none;
  vertical-align: 0.15em;
  opacity: 1;
}
:root[data-jx-binding-display="names"] data[data-jx-tag]:not(:has(> *)) {
  border-radius: 4px;
  background: color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 14%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 45%, transparent);
  font-size: 0;
}
:root[data-jx-binding-display="names"] data[data-jx-tag]:not(:has(> *))::before {
  content: attr(data-jx-tag-label);
  margin-inline: 0;
  padding: 0 5px;
  color: var(--jx-canvas-binding, #7c3aed);
  font: 500 12px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-style: normal;
  letter-spacing: normal;
  text-transform: none;
  vertical-align: baseline;
  opacity: 1;
}
[data-jx-bound-field]:is(:hover:not(:has([data-jx-bound-field]:hover)), [data-jx-active-block]) {
  outline: 1.5px dotted color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 70%, transparent);
  outline-offset: 3px;
}
[${TEMPLATE_ROW_ATTR}] {
  outline: 1.5px dashed color-mix(in srgb, var(--jx-canvas-binding, #7c3aed) 55%, transparent);
  outline-offset: 2px;
}
[${TEMPLATE_ROW_ATTR}]::before {
  content: "No items: showing the template";
  position: absolute;
  z-index: 2;
  transform: translateY(calc(-100% - 4px));
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--jx-canvas-binding, #7c3aed);
  color: #fff;
  font: 500 11px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-style: normal;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  pointer-events: none;
}
data[data-jx-tag][${STATUS_ATTR}] {
  text-decoration: underline dotted color-mix(in srgb, #808080 70%, transparent);
  text-underline-offset: 0.2em;
}
data[data-jx-tag][${STATUS_ATTR}="failed"] {
  text-decoration: underline wavy color-mix(in srgb, var(--jx-canvas-danger, #d92d20) 70%, transparent);
}
data[data-jx-tag][${STATUS_ATTR}]:empty::before {
  content: attr(data-jx-tag-label) " \\00B7  " attr(${STATUS_NOTE_ATTR});
}
[${STATUS_ATTR}]:not(data) {
  outline: 1.5px dotted color-mix(in srgb, #808080 60%, transparent);
  outline-offset: 2px;
}
[${STATUS_ATTR}="failed"]:not(data) {
  outline-color: color-mix(in srgb, var(--jx-canvas-danger, #d92d20) 60%, transparent);
}
[${TEMPLATE_ROW_ATTR}][${STATUS_ATTR}]::before {
  content: attr(${STATUS_NOTE_ATTR}) ": showing the template";
  background: color-mix(in srgb, #808080 85%, transparent);
}
[${TEMPLATE_ROW_ATTR}][${STATUS_ATTR}="failed"]::before {
  background: color-mix(in srgb, var(--jx-canvas-danger, #d92d20) 85%, transparent);
}
[${ROWS_MORE_ATTR}]:hover::after {
  content: attr(${ROWS_MORE_ATTR});
  position: absolute;
  z-index: 2;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, #808080 85%, transparent);
  color: #fff;
  font: 500 11px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-style: normal;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  pointer-events: none;
}
`;

/**
 * The rules above for bound content, explained here rather than inside the template literal,
 * because a comment inside the string ships in iframe-entry.js (studio.md §4.5).
 *
 * A chip (`data[data-jx-tag]`) has NO rule at rest: it is an inline element with the text around
 * it, so the page reads as the page. Three states draw it:
 *
 * - One holding ELEMENTS is a computed list, and takes no box of its own (`display: contents`), so
 *   a flex or grid parent lays the list's nodes out as its own children. That one rule is in
 *   `CANVAS_OVERLAY_CSS`, because chips are drawn in every mode the document is prepared for
 *   (Project Styles and a diff side included), not only where it is edited.
 * - One that resolved to nothing draws its name, dimmed, so a binding with no value yet (no sample
 *   row, an empty field) still says what goes there instead of collapsing to nothing.
 * - While the caret is in its block (`[data-jx-active-block]`) it is a named token: tinted, with
 *   its name before its value, and a pointer over it, since a press there opens the tag (§6.9). No
 *   padding and no border, so only the name's own width moves text.
 *
 * `data-jx-binding-display="names"` on the root is `canvas.setBindingDisplay`: every text chip
 * draws its name INSTEAD of its value. The value is hidden by a zero font size, so the name is set
 * in a fixed chrome size rather than the block's own.
 *
 * A bound block's dotted outline is drawn while it is hovered or holds the caret, and at no other
 * time. Only the innermost hovered one draws, or every bound ancestor would light up with it. Its
 * LABEL is not drawn here at all: the frame reports the names with the hover (`NodeHit.bound`) and
 * the host draws them on its own overlay, and on a selected block the Bound pills of the block
 * action bar say them. A label drawn as the block's own `::before` took the place of a `::before`
 * the author wrote, and an image, which has no pseudo-elements, got none.
 *
 * A repeater with no items draws one row of its template (`data-jx-template-row`), marked at all
 * times, because that row is no item of the list and must not pass for one. The last row of a list
 * the row cap cut short says how many are drawn of how many while it is hovered. Both labels are
 * absolutely positioned with NO inset and no positioned host: each sits at its static position and
 * is lifted clear of the row, so the row's own `position` is left alone. They are still the row's
 * own pseudo-elements. An echo row has no rule: it reads as the page.
 *
 * A binding that has no value to draw says why, quietly (`data-jx-status`, written by
 * `stampStatuses` in `iframe-remote.ts`): still loading, failed, or not run on the canvas at all. A
 * chip is underlined, dotted in grey or wavy in red for a failure, and one with nothing in it draws
 * its name and the reason where an empty chip draws its name alone. A bound block gets a grey or
 * red dotted outline at all times, since nothing else about an image with no source says which of
 * the three it is. A template row says the reason in place of "No items". None of them is ever the
 * expression's text.
 */

/**
 * Draw every text chip as its value or as its name (`canvas.setBindingDisplay`, studio.md §6.9).
 *
 * One attribute on the root, which survives a render and a patch (they replace the container's
 * children only), so the parent may post the same value as often as it likes.
 *
 * @docs studio/interface/canvas
 */
export function applyBindingDisplay(doc: Document, display: BindingDisplay | null): void {
  if (display === "names") {
    doc.documentElement.dataset.jxBindingDisplay = "names";
  } else {
    delete doc.documentElement.dataset.jxBindingDisplay;
  }
}

/**
 * Keep the design/edit canvas stylesheet in sync with the render mode: present (idempotently) for
 * design/edit, removed otherwise (stylebook specimens must not show "Click here to add text..."
 * placeholders, and a git-diff side is read, not written).
 */
export function syncEditModeCss(doc: Document, mode: CanvasMode): void {
  const existing = doc.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`);
  if (mode !== "design" && mode !== "edit") {
    existing?.remove();
    return;
  }
  if (existing) {
    return;
  }
  const style = doc.createElement("style");
  style.id = EDIT_PLACEHOLDER_STYLE_ID;
  style.textContent = EDIT_PLACEHOLDER_CSS;
  doc.head.append(style);
}

/** Id of the injected canvas UA-substitute stylesheet (the overlay rules). */
export const CANVAS_OVERLAY_STYLE_ID = "jx-canvas-overlay-css";

/**
 * The UA rules the canvas corrects so it matches the built page: mostly stand-ins for what a
 * de-linked overlay or anchor has just lost, plus the wrapping an editing host would add.
 *
 * **This sheet's predicate IS the predicate of `setCanvasDelinkPopovers` /
 * `setCanvasDelinkCommands` — every mode — and that is the invariant to keep.** An attribute
 * renamed without its substitute rule is an overlay that can never be drawn: `popover` renamed to
 * `data-jx-popover` with no replacement hide rule lays every CLOSED panel out as ordinary in-flow
 * content and inflates the artboard, and a dialog stamped `data-jx-dialog-open` stays hidden behind
 * the UA `dialog:not([open])` for good. These rules used to ship inside `EDIT_PLACEHOLDER_CSS`,
 * which is installed for design/edit alone, so Stylebook and a git-diff side de-linked without
 * them. A read-only artboard must draw an overlay exactly as the design canvas does — a git-diff
 * pair is read side by side, and the artboard-growth argument below is about a content-sized frame,
 * not about editing.
 */
/*
 * NOTE: this is a template literal, so a BACKTICK anywhere inside — including in a CSS comment —
 * ends the string and produces a syntax error several lines later. Quote property names bare.
 */
export const CANVAS_OVERLAY_CSS = `
/* The UA rule a de-popovered element lost, re-supplied at UA-EQUIVALENT PRECEDENCE.

   The cascade layer is the mechanism and it is the whole point. An unlayered author declaration
   beats a layered one whatever its specificity, and every declaration applyStyle emits is an
   unlayered rule in an adopted sheet. That is exactly how author origin beats UA origin on the
   shipped page, so the canvas reproduces the real cascade rather than an approximation of it.

   This used to read "a base declaration is written as an INLINE style", which was true and is the
   reason the guarantee survived the move: inline beat layered harder still, and unlayered beats it
   by the same rule one step down. Jx emits no layer of its own, which is what keeps that true.

   Deliberately NOT forced with a priority flag. A popover whose base rule sets display is laid out
   on every page whether open or not; that is a real defect, @jxsuite/schema/overlays reports it as
   base-display, and the canvas's job is to SHOW it, not to hide it behind a stronger rule. */
@layer jx-canvas-ua {
  [data-jx-popover]:not([data-jx-popover-open]) {
    display: none;
  }
  dialog[data-jx-dialog-open] {
    display: block;
  }
  /* A de-linked anchor is no longer :any-link, so it loses the browser's own link look. Without
     this a link that a document never colours reads as plain text here and as a blue underlined
     link on the built page. */
  a[data-jx-href] {
    color: LinkText;
    text-decoration: underline;
  }
  /* The browser gives every editing host its own wrapping (break-word, and a break at a
     non-breaking space), and everything inside inherits it. The built page has no editing host, so a
     long word that overflows there must overflow here too. */
  [contenteditable]:not([contenteditable="false"]) {
    overflow-wrap: inherit;
    line-break: inherit;
    -webkit-nbsp-mode: normal;
  }
}
/* SHOWN IN PLACE, and the position declaration is what makes that true.

   Dropping the popover attribute drops the UA rule that made the panel fixed, so a panel that never
   set position itself — every one in the fleet — lands in normal flow at its document position,
   contributes to #jx-canvas-root's scrollHeight, and the host grows the artboard to fit it. That is
   the whole geometry fix, and it is why an open panel is reachable at all.

   The two alignment declarations are the other half, and they were found by measuring rather than
   by reasoning. Every drawer in the fleet is declared inside its header's flex row, so in flow it
   becomes a FLEX ITEM: align-items:center on the row centres a 904px panel on a 64px header and
   half of it sits above the artboard at a negative offset, where it contributes nothing to the
   scrollable overflow the host measures. Pinned to the start and refused any flex sizing, the same
   panel hangs down from its own position and the artboard grows by its full height.

   Forced, because a panel that DOES set position: fixed would otherwise keep it and be laid out
   against the frame's own viewport — which in a de-linked mode is the document's full height, so a
   drawer pinned with inset: 0 lands halfway down a long page and a short component frame clips it.
   This is a presentation override for a canvas affordance, the same kind as the layout-region
   dimming in EDIT_PLACEHOLDER_CSS, and it is NOT the same move as forcing display: that would hide
   a real defect in the document (base-display), while this hides nothing — the page in a browser
   renders the panel natively, top layer and all (§10.1). */
[data-jx-popover][data-jx-popover-open] {
  position: relative !important;
  inset: auto !important;
  align-self: start !important;
  flex: none !important;
  outline: 1px dashed color-mix(in srgb, #808080 55%, transparent);
  outline-offset: 2px;
}
[data-jx-popover][data-jx-popover-open]::before {
  content: "POPOVER \\00B7  SHOWN IN PLACE";
  position: absolute;
  top: 0;
  left: 0;
  z-index: 2;
  padding: 1px 5px;
  border-radius: 0 0 3px 0;
  background: color-mix(in srgb, #808080 78%, transparent);
  color: #fff;
  font: 700 9px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.08em;
  pointer-events: none;
}
dialog[data-jx-dialog-open] {
  position: relative !important;
  inset: auto !important;
  align-self: start !important;
  flex: none !important;
  outline: 1px dashed color-mix(in srgb, #808080 55%, transparent);
  outline-offset: 2px;
}
data[data-jx-tag]:has(> *) {
  display: contents;
}
dialog[data-jx-dialog-open]::before {
  content: "DIALOG \\00B7  SHOWN IN PLACE";
  position: absolute;
  top: 0;
  left: 0;
  z-index: 2;
  padding: 1px 5px;
  border-radius: 0 0 3px 0;
  background: color-mix(in srgb, #808080 78%, transparent);
  color: #fff;
  font: 700 9px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.08em;
  pointer-events: none;
}
`;

/**
 * Install the overlay stylesheet (idempotently): every render de-links its overlays, so every
 * render needs the rules that stand in for them.
 */
export function syncCanvasOverlayCss(doc: Document): void {
  const existing = doc.head.querySelector(`#${CANVAS_OVERLAY_STYLE_ID}`);
  if (existing) {
    return;
  }
  const style = doc.createElement("style");
  style.id = CANVAS_OVERLAY_STYLE_ID;
  style.textContent = CANVAS_OVERLAY_CSS;
  /* FIRST in the head, so `jx-canvas-ua` is declared before any layer a page's own CSS names. The
     earlier a layer is declared the weaker it is, and these rules stand in for the browser's. */
  doc.head.prepend(style);
}

/** Id of the injected git-diff change-mark stylesheet. */
export const DIFF_MARK_STYLE_ID = "jx-canvas-diff-css";

/**
 * Change marks for the diff artboards.
 *
 * **Colour is never the only encoding.** Each kind carries a distinct `border-left-style` and a
 * distinct gutter glyph, so the three states stay apart for a reader with a red/green deficiency in
 * the ordinary render, not only under forced colours. That is also what makes the forced-colours
 * block below cheap: it drops the wash and keeps style and glyph, which were already carrying the
 * meaning.
 *
 * **The forced-colours block has to live HERE, in the frame.** `styles/forced-colors.css` is chrome
 * and never reaches this document. The artboard's own opt-out (`forced-color-adjust: none` on
 * `iframe.canvas-iframe`) is about not repainting the AUTHOR'S palette, which is why these rules
 * add editor chrome through an attribute selector rather than restyling content.
 *
 * Hexes rather than custom properties for the reason `EDIT_PLACEHOLDER_CSS` gives: this is a
 * separate document where the parent's tokens do not exist. The pair is chosen against the white
 * artboard (`.canvas-panel-viewport` pins `background: white; color-scheme: light` whatever the
 * chrome theme is), so the dark chrome tints `--success`/`--danger` carry would be illegible here.
 */
export const DIFF_MARK_CSS = `
[data-jx-diff] {
  position: relative;
  border-left-width: 3px;
  border-left-color: currentColor;
}
[data-jx-diff]::before {
  position: absolute;
  top: 0;
  left: -3px;
  width: 3px;
  content: "";
}
[data-jx-diff="added"] {
  border-left-style: solid;
  border-left-color: #0a7c42;
  background: color-mix(in srgb, #0a7c42 12%, transparent);
}
[data-jx-diff="removed"] {
  border-left-style: double;
  border-left-color: #c9252d;
  background: color-mix(in srgb, #c9252d 12%, transparent);
}
[data-jx-diff="modified-before"] {
  border-left-style: dashed;
  border-left-color: #c9252d;
  background: color-mix(in srgb, #c9252d 8%, transparent);
}
[data-jx-diff="modified-after"] {
  border-left-style: dashed;
  border-left-color: #0a7c42;
  background: color-mix(in srgb, #0a7c42 8%, transparent);
}
[data-jx-diff-within] {
  border-left: 3px dotted color-mix(in srgb, #808080 60%, transparent);
}
@media (forced-colors: active) {
  [data-jx-diff],
  [data-jx-diff-within] {
    background: none;
    border-left-color: CanvasText;
  }
}
`;

/**
 * Keep the change-mark stylesheet in sync with whether this render carries marks.
 *
 * Gated on the MARKS, not on the mode. The decoration should depend on the payload the decoration
 * needs: a git-diff artboard whose comparison is still loading has no marks to show, and a mode
 * check would leave a stale sheet behind it.
 */
export function syncDiffCss(doc: Document, on: boolean): void {
  const existing = doc.head.querySelector(`#${DIFF_MARK_STYLE_ID}`);
  if (!on) {
    existing?.remove();
    return;
  }
  if (existing) {
    return;
  }
  const style = doc.createElement("style");
  style.id = DIFF_MARK_STYLE_ID;
  style.textContent = DIFF_MARK_CSS;
  doc.head.append(style);
}

/**
 * Stamp this artboard's change marks onto the rendered tree.
 *
 * Replaces the whole set: every previous `data-jx-diff` comes off first, so a render carrying no
 * marks clears the last one's rather than layering on it.
 *
 * **An unresolvable mark climbs to the nearest stamped ancestor** and lands there as
 * `data-jx-diff-within` — "something inside here changed that cannot be drawn here". Not every
 * document path reaches an element: a component's internals are created by its own
 * `connectedCallback` and never pass through {@link makeStamper}, and only the first expanded row
 * of a repeater carries the template's collapsed path. Dropping those marks silently would make the
 * artboard disagree with a count the header states out loud; climbing keeps the change locatable
 * and honest about its resolution.
 */
export function applyDiffMarks(container: HTMLElement, marks: WireDiffMarks | null): void {
  for (const stale of container.querySelectorAll("[data-jx-diff], [data-jx-diff-within]")) {
    if (stale instanceof HTMLElement) {
      delete stale.dataset.jxDiff;
      delete stale.dataset.jxDiffWithin;
    }
  }
  if (!marks?.length) {
    return;
  }
  for (const mark of marks) {
    const exact = elementForPath(container, mark.path);
    if (exact) {
      exact.dataset.jxDiff = mark.kind;
      continue;
    }
    /* Climb by whole `["children", i]` hops: a path's segments come in that pairing, so dropping
       one at a time would ask for `[..., "children"]`, which is never an address. */
    let { path } = mark;
    while (path.length >= 2) {
      path = path.slice(0, -2);
      const ancestor = elementForPath(container, path);
      if (ancestor) {
        ancestor.dataset.jxDiffWithin = "";
        break;
      }
    }
  }
}

/**
 * Whether a canvas mode gets a live caret. Design and edit are the interactive modes; stylebook
 * specimens are not documents, and a git-diff side is read, not written.
 */
export function isEditableMode(mode: CanvasMode | string): boolean {
  return mode === "design" || mode === "edit";
}

/**
 * Make the render container the document's single editing host (or take that back for stylebook and
 * git-diff renders).
 *
 * Putting `contenteditable` on the CONTAINER rather than on one block at a time is what buys the
 * fluid caret: click-to-caret, line-aware Up/Down across blocks, Home/End, IME, and cross-block
 * drag-select all become the browser's job. What the browser must NOT do is restructure the
 * document, and that is taken back at the `beforeinput` chokepoint — see
 * {@link file://./editable-actions.ts}.
 *
 * `spellcheck` is left on (it is a writing surface), but the native
 * `autocorrect`/`writingsuggestions` affordances are declined: they mutate text without a
 * `beforeinput` we can attribute to a user intent, which would desync the shadow doc.
 */
export function syncEditableRoot(container: HTMLElement, mode: CanvasMode): void {
  if (!isEditableMode(mode)) {
    container.removeAttribute("contenteditable");
    container.removeAttribute("spellcheck");
    container.removeAttribute("role");
    container.removeAttribute("aria-multiline");
    container.removeAttribute("aria-label");
    return;
  }
  container.contentEditable = "true";
  container.spellcheck = true;
  container.setAttribute("autocorrect", "off");
  container.setAttribute("writingsuggestions", "false");
  // The caret must never look like a drag handle: reordering is the block action bar's handle only.
  container.setAttribute("draggable", "false");
  /*
   * A bare `contenteditable` div announces as an unlabelled group in most screen readers, so the one
   * surface an author types into was the least described thing in the editor. `textbox` +
   * `aria-multiline` is the role the editable region actually plays, and the label names it — the
   * canvas is inside a cross-origin iframe, so a reader traversing in has no surrounding context to
   * infer it from.
   *
   * Scoped deliberately: this names the editing REGION, and no block gains a role here. A block's
   * role is the author's own content, and blocks are navigated by structure through the Outline and
   * the selection keys (studio.md §8.2.8).
   */
  container.setAttribute("role", "textbox");
  container.setAttribute("aria-multiline", "true");
  container.setAttribute("aria-label", "Document content");
}

/** Id of the injected stylebook-mode chrome stylesheet (section/card scaffolding). */
export const STYLEBOOK_STYLE_ID = "jx-canvas-stylebook-css";

/**
 * Card/section chrome for the stylebook specimen document, ported from the parent editor stylesheet
 * with self-contained fallback values (the parent theme vars don't exist in the iframe).
 * Deliberately OMITS the Insert palette's `pointer-events: none` on `[part="element-card-preview"]`
 * (`surfaces/panel-elements.json`) — the iframe owns hit-testing and needs real hits on the
 * specimens.
 */
export const STYLEBOOK_CSS = `
.sb-root {
  padding: 16px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
}
.sb-section {
  margin-bottom: 24px;
}
.sb-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: color-mix(in srgb, #808080 70%, transparent);
  padding: 8px 0 4px;
  border-bottom: 1px solid color-mix(in srgb, #808080 25%, transparent);
  margin-bottom: 8px;
}
.sb-body {
  padding: 4px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.element-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  border: 1px solid color-mix(in srgb, #808080 30%, transparent);
  border-radius: 4px;
  overflow: hidden;
  margin-bottom: 6px;
}
.element-card-preview {
  background: #fff;
  padding: 6px 8px;
  min-height: 32px;
  display: flex;
  align-items: center;
  overflow: hidden;
}
.element-card-preview > * {
  max-width: 100%;
  margin: 0;
}
/* A list keeps its inline-start padding: its markers are drawn in it, and with none they are
   clipped by the card ("1." shows as "."). Every other specimen sits flush in its card. */
.element-card-preview > :not(ol, ul, menu) {
  padding: 0;
}
.element-card-preview > hr {
  width: 100%;
  border: none;
  border-top: 1px solid color-mix(in srgb, #808080 40%, transparent);
}
.element-card-preview > input,
.element-card-preview > textarea,
.element-card-preview > select,
.element-card-preview > button,
.element-card-preview > progress,
.element-card-preview > meter {
  font-size: 11px;
}
/* An interactive element's state row (studio.md §7.2): one captioned copy per state, side by side. */
.element-card-preview.sb-states {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
  align-items: stretch;
  padding: 8px;
}
.sb-states > .sb-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  padding: 10px 6px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, #808080 6%, transparent);
}
.sb-state > :not(.sb-state-label) {
  max-width: 100%;
  margin: 0;
}
.sb-state > input,
.sb-state > textarea,
.sb-state > select,
.sb-state > button {
  font-size: 11px;
}
.sb-state-label {
  font-size: 11px;
  color: color-mix(in srgb, #808080 80%, transparent);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.element-card-label {
  padding: 2px 6px;
  font-size: 11px;
  color: color-mix(in srgb, #808080 70%, transparent);
  background: color-mix(in srgb, #808080 8%, transparent);
  text-align: center;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.sb-fallback {
  padding: 12px;
  border: 1px dashed color-mix(in srgb, #808080 40%, transparent);
  border-radius: 4px;
  color: color-mix(in srgb, #808080 70%, transparent);
}
.sb-empty {
  padding: 48px;
  text-align: center;
  color: color-mix(in srgb, #808080 70%, transparent);
  font-size: 13px;
}
`;

/**
 * Keep the stylebook chrome stylesheet in sync with the render mode: present (idempotently) for
 * stylebook, removed otherwise.
 */
export function syncStylebookCss(doc: Document, mode: CanvasMode): void {
  const existing = doc.head.querySelector(`#${STYLEBOOK_STYLE_ID}`);
  if (mode !== "stylebook") {
    existing?.remove();
    return;
  }
  if (existing) {
    return;
  }
  const style = doc.createElement("style");
  style.id = STYLEBOOK_STYLE_ID;
  style.textContent = STYLEBOOK_CSS;
  doc.head.append(style);
}

/**
 * The chrome tokens the standing render is drawn with, when it is a surface specimen's
 * (`iframe-specimen.ts`); null for every other render. Kept here so a site-style update that
 * arrives after the render is folded over the same tokens.
 */
let specimenTheme: JxStyle | null = null;

/**
 * The style block the site sheet is built from: the project's own, over the chrome's tokens when
 * the standing render is a surface specimen's (studio.md §4.6), so a project that sets a token
 * still wins. Null when there is neither.
 */
function withSpecimenTheme(siteStyle: JxStyle | null | undefined): JxStyle | null {
  const own = isNonNullObject(siteStyle) ? siteStyle : null;
  if (!specimenTheme) {
    return own;
  }
  return own ? { ...specimenTheme, ...own } : specimenTheme;
}

/**
 * Apply the project's site style as a real stylesheet (replace-in-place): custom properties on
 * `:root`, plain properties on `body`, conditional blocks dual-emitted per the forced-scheme
 * contract. A stylesheet — not inline root properties — so `:root[data-color-scheme]` override
 * selectors can win (spec.md §9.5), and so removed tokens can't linger on reused iframes.
 */
export function applySiteStyle(
  siteStyle: JxStyle | null | undefined,
  mediaQueries: Record<string, string> = {},
): void {
  const existing = document.head.querySelector(`#${SITE_STYLE_ID}`);
  const style = withSpecimenTheme(siteStyle);
  if (!style) {
    existing?.remove();
    return;
  }
  /* `canvasStyleValue`, not `transposeCanvasUnits`: the site style block is CSS the canvas emits
     itself, so a `url()` in it needs the same asset resolution every other declaration gets. */
  const css = buildSiteStyleCSS(style, mediaQueries, canvasStyleValue);
  if (existing) {
    existing.textContent = css;
    return;
  }
  const tag = document.createElement("style");
  tag.id = SITE_STYLE_ID;
  tag.textContent = css;
  document.head.append(tag);
}

/**
 * Force or clear the color-scheme preview on the iframe's root element (the platform's
 * data-color-scheme contract, spec.md §9.5). Survives re-renders and patches — renders only replace
 * the container's children, never the root element.
 */
export function applyPreviewColorScheme(doc: Document, scheme: ColorScheme | null): void {
  if (scheme) {
    doc.documentElement.dataset.colorScheme = scheme;
  } else {
    delete doc.documentElement.dataset.colorScheme;
  }
}

/** The `lang` and `dir` a frame's root booted with, which a frame with no language goes back to. */
export interface LocaleBaseline {
  lang: string | null;
  dir: string | null;
}

/** Read the root's `lang` and `dir` as the frame booted them (`canvas.html` is `lang="en"`). */
export function captureLocaleBaseline(doc: Document): LocaleBaseline {
  const root = doc.documentElement;
  return { dir: root.getAttribute("dir"), lang: root.getAttribute("lang") };
}

/** Write one root attribute, or remove it for null. */
function setRootAttribute(root: Element, name: string, value: string | null): void {
  if (value === null) {
    root.removeAttribute(name);
  } else {
    root.setAttribute(name, value);
  }
}

/**
 * Set the artboard's language (studio.md §20.2): `lang` and `dir` on the frame's root, the only
 * writer of either. `dir` is what makes an RTL document actually mirror, and `lang` is what CSS's
 * `:lang()` and the font stack select on. The root survives a render, which replaces only the
 * container's children, so the value holds until the next one arrives.
 *
 * `null`, a project that declares no locales, restores the language the frame booted with rather
 * than removing it, so applying the value on every render does not strip `canvas.html`'s
 * `lang="en"` from every canvas of a monolingual project. A left-to-right language writes no
 * `dir="ltr"`, as the built page never does (`site-architecture.md` §13.4): it restores the booted
 * `dir`.
 */
export function applyPreviewLocale(
  doc: Document,
  locale: WireLocale | null,
  baseline: LocaleBaseline,
): void {
  const root = doc.documentElement;
  setRootAttribute(root, "lang", locale?.locale ?? baseline.lang);
  setRootAttribute(root, "dir", locale?.dir === "rtl" ? "rtl" : baseline.dir);
}

/**
 * An overlay a surface specimen's render drew open because the surface IS that overlay
 * (`showRootOverlay` in `iframe-specimen.ts`, studio.md §4.6). The tab's open state did not open
 * it, so clearing that state does not close it.
 */
const NOT_HELD = ":not([data-jx-overlay-held])";

/**
 * Draw the popover at `path` open, and every other one closed.
 *
 * The canvas-only twin of `showPopover()` — one attribute, no top layer, no light dismiss, and
 * idempotent, so the parent may post the same value as often as it likes. Re-applied after every
 * render AND after every patch: an `attributes` op routes through `replaceSubtree`, which rebuilds
 * the element and takes the attribute with it.
 *
 * A path naming a node that is not a de-popovered panel opens nothing rather than throwing — the
 * frame's copy of a value the host may have computed against a document it has since changed.
 *
 * @param root - The render container (`#jx-canvas-root`).
 * @param path - Serialized document path of the popover to open, or null to close them all.
 * @docs studio/interface/canvas
 */
export function applyCanvasPopoverOpen(root: ParentNode, path: string | null): void {
  for (const el of root.querySelectorAll<HTMLElement>(`[data-jx-popover-open]${NOT_HELD}`)) {
    delete el.dataset.jxPopoverOpen;
  }
  if (path === null) {
    return;
  }
  const target = root.querySelector<HTMLElement>(`[data-jx-popover]${jxPathSelector(path)}`);
  if (target) {
    target.dataset.jxPopoverOpen = "";
  }
}

/**
 * Mark the one `<dialog>` the canvas draws open — the dialog twin of
 * {@link applyCanvasPopoverOpen}.
 *
 * @param root - The render container (`#jx-canvas-root`).
 * @param path - Serialized document path of the dialog to open, or null to close them all.
 * @docs studio/interface/canvas
 */
/*
 * The dialog rules in the sheet above, explained here rather than inside the template literal,
 * because a comment inside the string ships in iframe-entry.js.
 *
 * `dialog[data-jx-dialog-open] { display: block }` in the `jx-canvas-ua` layer is the dialog's
 * other half: its authored `open` is renamed away, so the browser's own
 * `dialog:not([open]) { display: none }` keeps every dialog closed, and this is the one rule that
 * shows the dialog the canvas opened. Layered for the reason the popover rule gives: an author
 * `display` on the base rule beats it, and that defect (@jxsuite/schema/dialogs' base-display) has
 * to show on the canvas rather than hide behind a stronger rule.
 *
 * The forced `position` block is the popover's, by the same move: the UA's absolute positioning
 * and modal top layer are gone with the renamed attributes, so the open dialog lays out in normal
 * flow at its document position and the artboard grows to fit it. The page in a browser renders it
 * modally, backdrop and all.
 */
export function applyCanvasDialogOpen(root: ParentNode, path: string | null): void {
  for (const el of root.querySelectorAll<HTMLElement>(`[data-jx-dialog-open]${NOT_HELD}`)) {
    delete el.dataset.jxDialogOpen;
  }
  if (path === null) {
    return;
  }
  const target = root.querySelector<HTMLElement>(`dialog${jxPathSelector(path)}`);
  if (target) {
    target.dataset.jxDialogOpen = "";
  }
}

/** Inject the document's `$head` (link/meta/script) into the iframe's <head>, de-duped by href/src. */
export function injectHead(doc: JxDocument, assets: AssetContext | null = null): void {
  const head = doc.$head;
  if (!Array.isArray(head)) {
    return;
  }
  for (const entry of head) {
    // A `$head` array read off disk can hold a null or a tagless entry; neither emits anything.
    if (!isNonNullObject(entry) || !entry.tagName) {
      continue;
    }
    const tag = String(entry.tagName).toLowerCase();
    // Skip inline scripts in design/edit; they're for the live page, not the editor canvas.
    if (tag === "script" && !entry.attributes?.src) {
      continue;
    }
    const attrs = { ...entry.attributes };
    for (const key of ["href", "src"]) {
      const val = attrs[key];
      if (!isString(val) || val === "") {
        continue;
      }
      if (!val.startsWith("/") && !val.startsWith(".") && !val.startsWith("http")) {
        /* The bare-specifier lane owns `/node_modules/<pkg>` — the HOST's URL space, not the
           project's. A project resolver has nothing to resolve it to, so it never sees it. */
        attrs[key] = `/node_modules/${val}`;
        continue;
      }
      attrs[key] = resolveAssetRef(val, assets) ?? val;
    }
    const sel = `${tag}${attrs.href ? `[href="${String(attrs.href)}"]` : ""}${attrs.src ? `[src="${String(attrs.src)}"]` : ""}`;
    if (sel !== tag && document.head.querySelector(sel)) {
      continue;
    }
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    if (entry.textContent) {
      el.textContent = String(entry.textContent);
    }
    document.head.append(el);
  }
}

/**
 * Build the `onNodeCreated` hook that stamps `data-jx-path` (page content) or `data-jx-layout-path`
 *
 * - `data-jx-layout-file` (layout-originated nodes) on rendered nodes.
 *
 * A node inside a repeater is drawn once per row, and only the active row's carries `data-jx-path`:
 * every other row's carries the same path as `data-jx-echo-path` (studio.md §4.5,
 * `iframe-rows.ts`). Each stamped node's scope is kept in `view`, so a patch can draw the node
 * again with the row it was drawn in. A caller with no rows to keep passes no view and gets one of
 * its own.
 */
export function makeStamper(ctx: PathMapCtx, view: RowView = newRowView()) {
  /*
   * Paths of the component instances frozen below. Nodes arrive parent-first and `onNodeCreated`
   * fires straight after `createElement`, BEFORE the node is attached — so there is no ancestor to
   * walk at stamp time, and the path is the only way to know a node landed inside an island.
   */
  const islands: (string | number)[][] = [];
  const insideIsland = (path: (string | number)[]): boolean =>
    islands.some(
      (island) => path.length > island.length && island.every((seg, i) => path[i] === seg),
    );

  /*
   * Paths of the elements whose children are DRAWN FROM DATA: computed children (spec.md §8.4) and
   * a chip, whose content is a binding's live value (an array there is spliced as nodes). The
   * runtime renders those children with paths under the element's, as if they were the document's
   * own, but the document holds a binding there, not nodes: a stamped paragraph of a post's body
   * was a caret target whose every keystroke addressed a node that does not exist. Left unstamped,
   * a click inside one selects the element that draws them.
   */
  const drawn: (string | number)[][] = [];
  const insideDrawn = (path: (string | number)[]): boolean =>
    drawn.some((root) => path.length > root.length && root.every((seg, i) => path[i] === seg));

  /*
   * Paths of the `$switch` cases that are another document (`{ "$ref" }`). The runtime fetches and
   * renders one at `[…, "cases", key]`, but nothing under that path is in THIS document, so its
   * root and everything below go unstamped and the root is closed to the caret.
   */
  const external: (string | number)[][] = [];
  const externalRoot = (path: (string | number)[]): (string | number)[] | undefined =>
    external.find((root) => path.length >= root.length && root.every((seg, i) => path[i] === seg));

  return (created: Node, path: (string | number)[], def: JxElement | string, scope?: JxScope) => {
    if (!(created instanceof HTMLElement)) {
      return;
    }
    /* A chip is not a node of the document (§4.5): it carries the expression it stands for, its
       name and its kind, and no path. The values come from the definition rather than from its
       `attributes`, where the runtime would resolve the `${…}` it is meant to carry verbatim. */
    const tag = tagMarkOf(def);
    if (tag) {
      created.dataset.jxTag = tag.source;
      created.dataset.jxTagLabel = tag.label;
      created.dataset.jxTagKind = tag.kind;
      // Where the chip stands in the document is part of what it stands for: see TAG_MEMBER_ATTR.
      if (tag.member) {
        created.dataset.jxTagMember = "";
      }
      if (tag.ref !== undefined) {
        created.dataset.jxTagRef = tag.ref;
      }
      /* The scope the chip was drawn with, so a chip that drew nothing can be asked why
         (`chipFailure`): a row's chip reads the row, and only its own scope has it. */
      if (scope) {
        view.scopes.set(created, scope);
      }
      drawn.push(path);
      return;
    }
    // The one element a templated string member is drawn as: its runs and chips, and no path.
    if (isTextRun(def)) {
      created.dataset.jxText = "";
      return;
    }
    if (insideDrawn(path)) {
      return;
    }
    const outside = externalRoot(path);
    if (outside) {
      if (outside.length === path.length && isEditableMode(ctx.canvasMode)) {
        created.contentEditable = "false";
      }
      return;
    }
    if (isNonNullObject(def) && isTemplateString(def.children)) {
      drawn.push(path);
    }
    if (isNonNullObject(def) && def.$switch && isNonNullObject(def.cases)) {
      for (const [key, body] of Object.entries(def.cases)) {
        if (isRef(body)) {
          external.push([...path, "cases", key]);
        }
      }
    }
    // The OPENED document's root can itself be a component definition (`tagName: "eer-cta"`). If
    // That tag is already registered in this realm (a previously-rendered page instantiated it —
    // Hosts persist across tab switches), the upgrade's connectedCallback would wipe the stamped
    // Editable tree and re-render a live instance with default state. Mark the root so the
    // Runtime's element class leaves it alone (see defineElement's connectedCallback guard).
    const isCustomRoot =
      path.length === 0 &&
      isNonNullObject(def) &&
      isString(def.tagName) &&
      def.tagName.includes("-");
    // A surface specimen's root is an instance the kit draws, not a definition being edited.
    const isDefinitionRoot = isCustomRoot && ctx.instanceRoot !== true;
    if (isDefinitionRoot) {
      created.dataset.jxDefinitionRoot = "";
    }
    // A component INSTANCE is an atomic island inside the editing host: its internals are rendered
    // By the component's own connectedCallback from another document, so a caret must never wander
    // Into them and native editing must never restructure them. `contenteditable="false"` makes the
    // Browser treat the whole instance as one uneditable unit — arrow past it, select it whole,
    // Delete it whole — which is exactly the desired behaviour. The prop-bound text INSIDE it stays
    // Editable via a nested editing host (see iframe-editable-root's prop-bound activation).
    //
    // The opened document's own root is excluded: when a component definition is the file being
    // Edited, its subtree IS the document and must stay editable.
    const isIsland =
      !isCustomRoot && created.tagName.includes("-") && isEditableMode(ctx.canvasMode);
    if (isIsland) {
      created.contentEditable = "false";
      islands.push(path);
    }
    const classified = classifyRenderNode(path, def, ctx);
    if (classified.kind === "layout") {
      // A layout node has no page-document path, but it is NOT anonymous: stamp where it came from
      // So a click on it can select it and offer to open the layout at that node. Without this the
      // Two most clickable strings on a brand-new project ("My Site", "Built with Jx") answered a
      // Click with nothing at all.
      created.dataset.jxLayoutPath = serializeJxPath(classified.layoutPath);
      if (classified.layoutFile) {
        created.dataset.jxLayoutFile = classified.layoutFile;
      }
      if (classified.chrome) {
        // Chrome — a region of the layout that does NOT wrap the page content. Marked so the canvas
        // Can dim and label it, and frozen so no caret can land there. The container is permanently
        // `contenteditable`, so without this the browser happily put a caret in the site header and
        // Then dropped every keystroke on the floor at the `beforeinput` chokepoint: the one place a
        // New author is most likely to click looked editable and silently was not.
        created.dataset.jxLayoutRegion = "";
        if (isEditableMode(ctx.canvasMode)) {
          created.contentEditable = "false";
        }
      }
      return;
    }
    if (scope) {
      view.scopes.set(created, scope);
    }
    /* Exactly one row of a repeater is addressable. Stamped here, at creation, because the runtime
       reads the stamp as it applies the node's attributes (a popover, a dialog and a command are
       de-linked on a stamped node, of either kind); `syncRows` settles the rest once the rows
       that exist are known. */
    const serialized = serializeJxPath(classified.path);
    if (classified.rows.length > 0) {
      created.setAttribute(ROW_ATTR, JSON.stringify(classified.rows));
    }
    if (isActiveRow(view, classified.path, classified.rows)) {
      created.dataset.jxPath = serialized;
    } else {
      created.dataset.jxEchoPath = serialized;
    }
    /* A node the runtime draws on its own (a `$switch` that flipped, a case that loaded, a row a
       list added) is created outside any draw, with the path its list or switch was made with and
       nothing to settle it. Asked for here; a draw settles what it creates itself. */
    view.settleSoon?.();
    /*
     * SLOTTED PAGE CONTENT IS NOT COMPONENT INTERNALS.
     *
     * The island above exists to keep the caret out of what a component renders for itself. But a
     * component's CHILDREN are the author's own document — in jx-markdown,
     *
     *     :::eer-intro
     *     If you need reliable rental equipment fast, request a quote today!
     *     :::
     *
     * is a paragraph the author typed, stamped here with its own `data-jx-path`. Inheriting the
     * island's `contenteditable="false"` made every such paragraph uneditable: on a page written
     * this way — which is most component-using pages — the caret could not be placed anywhere at
     * all, and the only route to the text was the properties sidebar.
     *
     * Re-opening on the STAMPED node alone is what keeps the distinction. Component internals are
     * created by the component's own `connectedCallback` in another document and never pass through
     * this stamper, so they stay frozen; prop-bound internals keep their nested-host activation
     * (see iframe-editable-root's `onPointerDownCapture`).
     */
    if (!isIsland && isEditableMode(ctx.canvasMode) && insideIsland(path)) {
      created.contentEditable = "true";
    }
  };
}

/**
 * Recover canvas images that fail their first load. Registered components create their <img> in
 * connectedCallback AFTER async registration, so on a cold first render those requests can fire
 * before the loopback server is warm and 404 — which the browser then caches as a
 * permanently-broken <img>. This re-fires a failed request a few times with backoff (exactly what
 * the manual canvas re-render does), recovering the image without a full re-render. Bounded
 * per-image so a genuinely missing file settles broken. Intentional data: placeholders never error,
 * so they're untouched. Returns a teardown that removes the listener. <img> error events don't
 * bubble, so listen in CAPTURE.
 *
 * An image that settles broken (no retry left, or a source no retry could fix) is marked
 * `empty-media-placeholder`, which the edit stylesheet draws as the image placeholder: a `src` that
 * is merely BOUND resolves and draws the picture, and only a missing or failed one is a placeholder
 * (studio.md §4.5). A later load takes the mark off.
 */
/**
 * Whether a failed `<img>` is one a retry could ever fix.
 *
 * Read from the AUTHORED attribute, not `img.src`: the property is the RESOLVED url, and an empty
 * `src=""` resolves to the document's own url, so a check on the property never saw the empty
 * source it meant to skip. The frame then re-requested `canvas.html` as an image three times, and
 * its quiescence report counted each failure as a pending retry, holding Studio's idle probe open
 * for a component drawn without its image prop. A data: URL never errors transiently either.
 */
export function isRetryableImage(img: HTMLImageElement): boolean {
  const raw = img.getAttribute("src")?.trim() ?? "";
  return raw !== "" && !raw.startsWith("data:");
}

/** The class the edit stylesheet draws as the image placeholder (`EDIT_PLACEHOLDER_CSS`). */
const FAILED_MEDIA_CLASS = "empty-media-placeholder";

export function installCanvasImageRetry(root: HTMLElement, maxAttempts = 3): () => void {
  const attempts = new WeakMap<HTMLImageElement, number>();
  const onError = (event: Event): void => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) {
      return;
    }
    // An empty or data: source is not a request a retry could fix.
    if (!isRetryableImage(img)) {
      img.classList.add(FAILED_MEDIA_CLASS);
      return;
    }
    const attempt = (attempts.get(img) ?? 0) + 1;
    if (attempt > maxAttempts) {
      // Bounded: a genuinely missing file settles broken instead of retrying forever.
      img.classList.add(FAILED_MEDIA_CLASS);
      return;
    }
    attempts.set(img, attempt);
    setTimeout(() => {
      // Re-fire the request by clearing then re-assigning the same src (mirrors the manual re-render).
      const s = img.src;
      img.src = "";
      img.src = s;
    }, 150 * attempt);
  };
  const onLoad = (event: Event): void => {
    if (event.target instanceof HTMLImageElement) {
      event.target.classList.remove(FAILED_MEDIA_CLASS);
    }
  };
  root.addEventListener("error", onError, true);
  root.addEventListener("load", onLoad, true);
  return () => {
    root.removeEventListener("error", onError, true);
    root.removeEventListener("load", onLoad, true);
  };
}

/** What a full render is given: the resolved document and everything that decides how it draws. */
export interface RenderDocumentOptions {
  container: HTMLElement;
  doc: JxDocument;
  docBase: string;
  mode: CanvasMode;
  mapperCtx: PathMapCtx;
  siteStyle?: JxStyle | null;
  /**
   * How this host addresses project media, or null when the canvas origin serves the site's own URL
   * space (desktop, `jx dev`) and references need no resolution at all.
   */
  assets?: AssetContext | null;
  /**
   * Who answers this render's remote lookups (studio.md §4.5): the frame's own handler over the
   * tab's kept answers, under which an automatic `GET` request and a `timing: "server"` call each
   * run once. Absent or null outside an editable view, and for a host that sent no remote data:
   * neither then runs on the canvas at all.
   */
  remoteLookup?: RemoteLookupHandler | null;
  /** The project's pure named formulas a component inherits (spec.md §13.4); absent for none. */
  projectFormulas?: Record<string, JxStateDefinition>;
  /** Change marks for a git-diff artboard, in this side's own document coordinates. */
  diffMarks?: WireDiffMarks | null;
  /** Serialized path of the popover to draw open, or null/absent for none. */
  popoverOpen?: string | null;
  /** The dialog to draw open after this render, serialized; the twin of `popoverOpen`. */
  dialogOpen?: string | null;
  /**
   * The frame's repeater rows (`iframe-rows.ts`): which row of each repeater is active, the row cap
   * and the sample items. Absent for a caller with none to keep, which draws every repeater on its
   * first row.
   */
  rows?: RowView;
  /** Called after a repeater redrew itself once this render is in the document. */
  onRowsChanged?: () => void;
  /**
   * The surface specimen this render resolves with (studio.md §4.6): one of Studio's own surfaces,
   * and which of its variants. Absent or null for every other document.
   */
  specimen?: { name: string; variant: string | null } | null;
  /**
   * The working language the runtime sends as `$locale` with each class it resolves (studio.md
   * §20.6), or absent/null for none.
   */
  workingLocale?: string | null;
}

/**
 * The asynchronous half of a full render: register the document's components and build its scope,
 * touching neither the container, nor the rules the picture already in it is drawn with, nor the
 * canvas's own head-level sheets (the site style and the mode sheets). Resolves to the synchronous
 * half, which draws the tree into `container` in place of its current children and returns a handle
 * whose `dispose()` stops the reactive scope. `remoteLookup` decides whether server functions and
 * automatic requests run (once each, through the handler, in an editable view that has one; not at
 * all otherwise).
 *
 * It does set the runtime's module-level render flags and append the document's `$head` before it
 * awaits, because registering components and building the scope read them, and nothing undoes
 * either for a render that never commits. A binding of the standing tree that re-runs meanwhile
 * therefore draws under the next render's flags; the next render to be prepared sets them again.
 *
 * Split here because this half takes real time (150 to 300 ms on a site of components, measured)
 * and the frame used to release the previous render BEFORE it: every escalation showed the old page
 * with its rules gone for as long as the new one took to build (§4.1). Whatever a caller must
 * release, it releases between the await and the call.
 *
 * **Nothing in the returned function may ever `await`.** Release, draw and swap sharing one task is
 * the whole guarantee, since a browser cannot paint inside a task, and no test DOM can see a paint
 * to catch the regression.
 */
export async function prepareResolvedDocument(
  opts: RenderDocumentOptions,
): Promise<() => RenderHandle> {
  /* FIRST, before anything emits CSS or an attribute. The resolver is module-global in the runtime,
     so it is set on every render — including to null — or a previous document's context would
     resolve this one's references. It cannot cross the realm as a function, which is why the parent
     posts the plain-data context and the resolver is closed over it here. */
  const assets = opts.assets ?? null;
  setCanvasAssetResolver(assets ? (value) => resolveAssetRef(value, assets) : null);
  /* Remote data (studio.md §4.5). `buildScope` resolves every state entry again on each full
     render, so a lookup the runtime were simply allowed to start would be started by every
     escalating authoring action (a Data panel edit, Enter inside component-wrapped content). An
     editable view therefore answers each one itself (`iframe-remote.ts`): the first ask runs, and
     every later one is handed what it answered. With no handler nothing runs, which is every
     other mode and a host that sent none. Set every render, to null too: the handler is
     realm-wide, like the two switches. */
  const remoteLookup = opts.remoteLookup ?? null;
  setRemoteLookupHandler(remoteLookup);
  const runsRemote = remoteLookup !== null;
  setSkipServerFunctions(!runsRemote);
  setDocumentParser(parseDocumentText);
  setSkipAutoRequests(!runsRemote);
  /* Set every render, to null too, for the resolver's reason: realm-wide, so a previous render's
     language would otherwise scope this one's collections. */
  setResolveLocale(opts.workingLocale ?? null);
  // Transpose viewport units (vh/vw/…) → container units (cqh/cqw/…) so they resolve against the
  // Canvas's fixed-size query container (canvas.html) instead of the iframe element. That decouples
  // Them from the iframe height, letting the host size the iframe to its content without `100vh`
  // Sections feeding back into an ever-growing height. Set every render (the iframe always wants it).
  setCanvasViewportTranspose(true);
  // De-link `<a href>` so clicks select the anchor instead of navigating the iframe. Not in Project
  // Styles: an `<a>` without `href` is not a link, so `:link`, `:any-link` and the UA's link colour
  // Could never match its specimen, and a project could not see the link styles it was setting
  // There. Its clicks are refused in the frame instead (`iframe-interaction.ts`).
  setCanvasDelinkAnchors(opts.mode !== "stylebook");
  /* De-popover in every mode: an OPEN popover is in the top layer, whose containing block is the
     viewport — a fiction here, since the frame is sized to its own content — and which contributes
     to no ancestor's scrollable overflow, so the artboard could never grow to fit one. A page opened
     in a browser keeps the real top layer, backdrop and all (§10.1). */
  setCanvasDelinkPopovers(true);
  /* And de-link invoker commands, `inert` and a dialog's `open` with them: a `show-modal` invoker
     would put its dialog in the top layer and make the rest of the page inert, which is the
     popover problem plus an unclickable document. The frame reports the click instead. */
  setCanvasDelinkCommands(true);
  /* Every component in the light DOM, whatever its `$shadow` or the project's `defaults.shadow`
     says (§4.2): inline prop editing, the edit-mode stylesheet and path lookups all read an
     instance's subtree from the document, and a closed root cannot be reached at all. Open in
     Browser is where a shadow component is seen as it ships. */
  setCanvasLightComponents(true);
  // Stamp `data-jx-bound-prop` on component-internal invertible text bindings in design/edit only —
  // The inline prop-edit affordance. Set every render so a stylebook render in the same Iframe
  // Clears it. A page's own bound text is drawn as chips (`prepareForEditMode`), whose
  // Content is a child and never `textContent`, so only component internals get stamped.
  setStampPropBindings(opts.mode === "design" || opts.mode === "edit");
  injectHead(opts.doc, assets);
  // Seed the runtime's root $media before buildScope so a COMPONENT with its own `@--name` blocks
  // But no own `$media` resolves the breakpoint to its real query (the iframe path calls buildScope
  // Directly and never the runtime's `Jx()` entry, which is the only other place _rootMedia is set).
  // Set it every render (even to `{}`) so a stale map from a previous document cannot leak.
  setRootMedia(opts.doc.$media ?? {});
  /* The project's formulas, for every component the frame instantiates (spec.md §13.4). Before the
     elements are registered, and every render, so a project that dropped one stops supplying it. */
  setProjectFormulas(opts.projectFormulas ?? null);
  // Register components BEFORE renderNode. The runtime only applies a custom element's `$props` when
  // That element is ALREADY defined (renderNode gates renderCustomElementWithProps on a truthy
  // `customElements.get(tagName)`); if we register after render, every component paints with its
  // Props dropped — it upgrades in place to the empty default state (<img src="">) — which was the
  // Empty-render regression. `registerElements` wraps each element in a per-element 5s Promise.race
  // Timeout and swallows failures internally, so awaiting it can't block the render indefinitely on
  // A slow/hanging component (the document still renders; an unresolved tag just stays inert).
  await registerElements(opts.doc, opts.docBase);
  // A typed function body compiles in buildScope, synchronously, so its eraser arrives first.
  await prepareBodies(opts.doc);
  /* A surface of Studio's own has no state and names no elements: its scope is its specimen's, and
     the kit it draws with is defined here, before the scope is built and the tree drawn. Imported
     on demand, so a frame that never opens a surface never loads a specimen, a kit document or
     the chrome's tokens. */
  const specimens = opts.specimen ? await import("./iframe-specimen") : null;
  const specimen =
    specimens && opts.specimen ? await specimens.prepareSpecimen(opts.specimen, opts.doc) : null;
  const $defs = await buildScope(opts.doc, specimen?.scope ?? {}, opts.docBase);
  if (!specimens || !specimen) {
    return () => commitResolvedDocument(opts, $defs, null);
  }
  /* The root of a surface is an INSTANCE of the kit element it names (a `jx-menu`, a `jx-dialog`),
     as it is when the shell mounts it, and never the definition the stamper would take a hyphenated
     root for. */
  const drawn = { ...opts, mapperCtx: { ...opts.mapperCtx, instanceRoot: true } };
  return () => {
    const handle = commitResolvedDocument(drawn, $defs, specimen.theme);
    const root = drawn.container.firstChild;
    if (root instanceof Element) {
      specimens.showRootOverlay(root);
    }
    return handle;
  };
}

/**
 * The synchronous half of a full render: the head-level sheets this mode and this site need, the
 * tree, and the swap. See {@link prepareResolvedDocument} for why it must stay synchronous.
 */
function commitResolvedDocument(
  opts: RenderDocumentOptions,
  $defs: IframeRenderCtx["defs"],
  theme: JxStyle | null,
): RenderHandle {
  specimenTheme = theme;
  /* The head-level sheets belong to the picture, so they change with it rather than ahead of it:
     written before the awaits, a mode switch restyled the OLD tree with the new mode's rules for
     as long as the new tree took to build, and a render that then failed left them that way. */
  applySiteStyle(opts.siteStyle, opts.doc.$media ?? {});
  syncEditModeCss(opts.container.ownerDocument, opts.mode);
  // The substitute rules for the attributes the de-link renamed. Same predicate as the de-link,
  // Not the narrower design/edit one: a Stylebook specimen and a git-diff side rename their
  // Overlays too, and without this sheet a closed panel would lay out in flow and an open dialog
  // Could never be shown.
  syncCanvasOverlayCss(opts.container.ownerDocument);
  syncStylebookCss(opts.container.ownerDocument, opts.mode);
  syncDiffCss(opts.container.ownerDocument, Boolean(opts.diffMarks?.length));
  /* This render's rows. What was drawn is the render's own (the lists standing on a sample, the
     ones cut short, each node's scope); what was chosen (the active rows, the cap, the samples) is
     the frame's, and arrives in `opts.rows`. */
  const rows: RowView = { ...(opts.rows ?? newRowView()), ...newDrawnState() };
  const onNodeCreated = makeStamper(opts.mapperCtx, rows);
  /* A list redraws itself whenever its items change, long after this function has returned, so the
     stamps are settled again each time. Not during the first draw: the tree is not in the
     container yet, and the one pass below settles it whole. */
  let live = false;
  /** Whether something was created since the stamps were last settled. */
  let unsettled = false;
  let queued = false;
  const settle = (): void => {
    unsettled = false;
    syncRows(opts.container, rows);
    opts.onRowsChanged?.();
  };
  const hooks = rowHooks(rows, opts.mapperCtx, () => {
    if (live) {
      settle();
    }
  });
  /* Anything else the runtime draws later has no hook: a `$switch` flips, an external case loads.
     The stamper asks as it stamps, and one microtask settles whatever that turn created, unless
     the list that created it has settled it already. */
  rows.settleSoon = () => {
    if (!live || rows.drawing > 0) {
      return;
    }
    unsettled = true;
    if (queued) {
      return;
    }
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (live && unsettled) {
        settle();
      }
    });
  };
  // The scope MUST be the runtime's (runScoped): renderNode creates its binding effects with the
  // Runtime's copy of @vue/reactivity, and scope collection is per module instance — a studio
  // EffectScope here collects nothing and dispose() would leak every effect of this render.
  const { result: el, stop } = runScoped(() =>
    renderNode(opts.doc, $defs, {
      ...hooks,
      _ctx: frameContext(opts.docBase),
      _path: [],
      onNodeCreated,
    }),
  );
  opts.container.replaceChildren(el);
  syncRows(opts.container, rows);
  live = true;
  applyCanvasPopoverOpen(opts.container, opts.popoverOpen ?? null);
  applyCanvasDialogOpen(opts.container, opts.dialogOpen ?? null);
  // Claim (or release) the editing host AFTER the tree lands, so the browser computes editability
  // Against the final DOM rather than an empty container.
  syncEditableRoot(opts.container, opts.mode);
  // Marks last, and for the same reason: they are resolved by querying stamped attributes, which
  // Only exist once the tree the stamper walked is actually in the container.
  applyDiffMarks(opts.container, opts.diffMarks ?? null);
  /* Stylebook specimens are component previews: an image a specimen has no source for draws as a
     placeholder (`preview-placeholder.ts`). Never in a page's canvas, where an empty image is
     something its author should see. */
  const stopPlaceholders = opts.mode === "stylebook" ? fillPreviewImages(opts.container) : null;
  return {
    ctx: {
      defs: $defs,
      docBase: opts.docBase,
      hooks,
      mapperCtx: opts.mapperCtx,
      mode: opts.mode,
      rows,
    },
    dispose: () => {
      // A list torn down with the render reports nothing worth settling.
      live = false;
      stopPlaceholders?.();
      stop();
    },
  };
}
