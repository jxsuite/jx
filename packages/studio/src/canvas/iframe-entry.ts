/// <reference lib="dom" />
/**
 * Canvas iframe entry — runs INSIDE the canvas iframe. It opens a postMessage channel to the parent
 * editor, announces `ready`, and renders the documents the parent posts via `render`. Kept tiny: it
 * pulls in only the render core, so the iframe bundle stays small.
 */

import { postMessageChannel } from "./iframe-channel";
import { rectOf } from "../utils/geometry";
import { displayTagName, isNodeObject, isNonNullObject, isRef } from "@jxsuite/schema/guards";
import {
  applyCanvasDialogOpen,
  applyCanvasPopoverOpen,
  applyPreviewColorScheme,
  applyPreviewLocale,
  captureLocaleBaseline,
  applySiteStyle,
  applyBindingDisplay,
  installCanvasImageRetry,
  isRetryableImage,
  prepareResolvedDocument,
  isEditableMode,
} from "./iframe-render";
import { measureHits, startInteraction } from "./iframe-interaction";
import {
  STAMPED_SELECTOR,
  enclosingRepeaterPaths,
  parseJxPath,
  serializeJxPath,
  stampedPathOf,
} from "./path-mapping";
import {
  activeRowsRecord,
  adoptActiveRows,
  nearestStampedEl,
  newRowView,
  normalizeRowLimit,
  promoteRowAt,
  syncRows,
} from "./iframe-rows";
import {
  AUTO_SCROLL_STEP,
  computeDropInstruction,
  resolveBlankCanvasDrop,
  rectFor,
  resolveDropTarget,
  scrollDirection,
} from "./iframe-drop";
import { startIframeInlineEdit } from "./iframe-inline-edit";
import { startIframeSlashBridge } from "./iframe-slash";
import { NO_TABLE, startKeyForwarding, startPanKeyReport } from "./iframe-keys";
import type { ForwardTable } from "./iframe-keys";
import { applyIframePatch, redrawStaleRows, textOpRedraws } from "./iframe-patch";
import { stampKept } from "../editor/kept-node";
import { disposeAllSubtrees } from "./iframe-subtree";
import { evaluateLiveExprs } from "./iframe-eval";
import { serializeDataScope } from "./serialize-scope";
import {
  adoptRemote,
  adoptRemoteResults,
  answerLookup,
  entryStatuses,
  inheritedStatuses,
  newRemoteStore,
  stampStatuses,
} from "./iframe-remote";
import {
  abandonEditing,
  activeBlockHolds,
  getActivePath,
  isEditableBlock,
  isEditing,
  setEditableVerdicts,
  setInlineVocabulary,
  stopEditing,
} from "../editor/inline-edit";
import { captureDocSelection, restoreDocSelection } from "./iframe-editable-root";
import { getNodeAtPath, isAncestor } from "../state";
import type { JxDocOp } from "../tabs/patch-ops";
import type { JxPath } from "../state";
// ObserveScope MUST come from the runtime: the $defs refs are created by the runtime's copy of
// @vue/reactivity, and dep tracking is per module instance — an effect from the studio's own copy
// Would never re-run when a dev-proxy data source settles.
import {
  evaluateTemplateValue,
  observeScope,
  preloadModule,
  reapplyStyle,
  redefineElement,
  resetDocumentStyles,
  setBodyEraserLoader,
  setCanvasAssetResolver,
  setNpmModuleResolver,
  setResolveToken,
} from "@jxsuite/runtime";
import { resolveAssetRef } from "./asset-resolve";
import { npmModuleUrl } from "./npm-modules";
import { loadBodyEraser } from "./body-eraser";
import { scriptAdopter } from "./iframe-scripts";
import type { AssetContext } from "./asset-resolve";
import { KIT_LOADERS } from "@jxsuite/ui/loaders";
import type { CanvasEnvelope, IframeChannel } from "./iframe-channel";
import { FRAME_CAPABILITIES, PAN_MODES } from "./iframe-protocol";
import { elementForPath } from "./iframe-position";
import { chipBlockActive, evaluateTemplates, rowCountOf, tagClickAt } from "./iframe-tags";
import type {
  CanvasMode,
  DragOverMsg,
  DragSrcKind,
  FileDropHit,
  IframeToParent,
  LayoutHit,
  ParentToIframe,
} from "./iframe-protocol";
import type { JxDocument, JxMutableNode, JxStyle } from "@jxsuite/schema/types";
import type { IframeRenderCtx, RenderDocumentOptions, RenderHandle } from "./iframe-render";
import { setBundleBase } from "../services/bundle-base";
import { bootPreviewRealm, isPreviewRealmSearch } from "../preview-realm/frame";
import type { PreviewRealmWindow } from "../preview-realm/frame";

/* Anchor shipped-asset URLs to this ENTRY's directory — see src/studio.ts for why only an
   entry may, and tests/entry-anchors.test.ts for the guard. */
setBundleBase(import.meta.url);

/*
 * The kit's behaviours, as LOADERS. A project on the canvas may use a kit element — the kit's own
 * stylebook pages do, and any site that imports one will — and the element's document names its
 * sidecar by `jx-ui:` specifier, which is a scheme nothing serves. The shell answers it by
 * importing every behaviour at boot (`registerUi()`); this frame answers it lazily, one chunk per
 * behaviour on first use, so a page that draws no kit element loads none of them and a page that
 * draws one loads only its own. Registered before anything renders, because the first document
 * may be the one that needs it. The ELEMENTS are not registered here on purpose: the frame draws
 * a project's definitions from the project's files, which is what makes an edit to a kit
 * component show on the canvas rather than the bundled copy (embedding.md §6, ui.md §10).
 */
for (const [specifier, load] of Object.entries(KIT_LOADERS)) {
  preloadModule(specifier, load);
}

/*
 * A document's `npm:` sidecar, from the package the project installed. The build bundles one
 * (`compiler/src/site/bundler.ts`); this frame asks the dev server, which bundles
 * `/node_modules/<package>/<subpath>` on demand through the package's own `exports`, the URL space
 * `registerElements` already imports a bare `$elements` specifier from.
 */
setNpmModuleResolver((specifier) => npmModuleUrl(specifier, location.href));

/**
 * A function body may be TypeScript (`spec.md` §23.1). The eraser carries a compiler, so the canvas
 * loads it as its own chunk, the first time a document it renders has a body that needs it: the
 * render waits for it (`prepareResolvedDocument`). A patch that brings in the first typed body
 * fails to compile, and the host answers that with a full render, which loads it.
 */
setBodyEraserLoader(loadBodyEraser);

/**
 * A document's own client script (`spec.md` §23.2) is text the render message carries beside the
 * documents, and is registered with this realm's runtime under the specifier they name it by.
 */
const adoptScripts = scriptAdopter({
  loadEraser: loadBodyEraser,
  preload: preloadModule,
  resolveNpm: (specifier) => npmModuleUrl(specifier, location.href),
});

/**
 * Resolve the drop placement for a forwarded cursor: point hit-test → nearest `[data-jx-path]` →
 * pure {@link computeDropInstruction}, or, over blank canvas, {@link resolveBlankCanvasDrop}. Returns
 * null when the cursor resolves to no droppable target (a layout's chrome). Shared by the
 * `dragMove` (display-only preview) and `drop` (fresh, authoritative) handlers.
 */
function previewAt(
  cursor: { x: number; y: number },
  src: DragSrcKind,
  shadowDoc: JxMutableNode,
  doc: Document,
) {
  const targetEl = resolveDropTarget(cursor.x, cursor.y, doc);
  if (!targetEl) {
    return resolveBlankCanvasDrop(cursor.x, cursor.y, doc, shadowDoc, src);
  }
  return computeDropInstruction(targetEl, cursor.y, shadowDoc, src);
}

/**
 * Whether a native drag carries OS files rather than an in-app pragmatic source. `types` is the one
 * part of `dataTransfer` readable during dragover (`files` is empty until drop, by design).
 */
export function isExternalFileDrag(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types ?? [])].includes("Files");
}

/**
 * The drag source a file drop is placed as. A dropped file becomes a NEW element, so it resolves
 * exactly like a palette block — `canDrop` never rejects it and `computeDropInstruction` needs no
 * file-specific branch.
 */
const FILE_DRAG_SRC: DragSrcKind = { type: "block" };

/**
 * The project's media versions, as the host last posted them (`assetVersions`). Module-level: one
 * frame per realm, and the map describes the PROJECT, not any one render. Folded into every
 * render's asset context by {@link versionedAssets}; empty until the host sends one, which resolves
 * every reference unversioned — the behaviour from before versions existed.
 */
let assetVersions: Readonly<Record<string, string>> = {};
/** Studio's repaint keys, posted beside the versions in the same message (studio.md §3.4). */
let assetRevisions: Readonly<Record<string, string>> = {};
/**
 * The asset context of the newest render accepted, WITHOUT versions — kept so a later
 * `assetVersions` can rebuild the resolver around the new map. Null when that render resolves
 * nothing.
 */
let liveAssets: AssetContext | null = null;

/** A render's asset context with the current versions folded in, or null for no resolution. */
function versionedAssets(assets: AssetContext | null): AssetContext | null {
  return assets ? { ...assets, revisions: assetRevisions, versions: assetVersions } : null;
}

/**
 * Describe the node under a file drag for the parent: its path, rect, and resolved tag. The tag
 * comes from the SHADOW DOC (the document's own `tagName`) when the path resolves there, because
 * that is what the parent will mutate; the rendered element's tag can differ for a component
 * instance, whose custom element renders as its template root.
 */
export function fileDropHitFor(
  targetEl: HTMLElement,
  shadowDoc: JxMutableNode | null,
): FileDropHit | null {
  const serialized = stampedPathOf(targetEl);
  if (serialized == null) {
    return null;
  }
  const path = parseJxPath(serialized);
  const node = shadowDoc ? getNodeAtPath(shadowDoc, path) : undefined;
  return {
    path,
    rect: rectFor(targetEl),
    tagName: (displayTagName(node?.tagName) || targetEl.tagName).toLowerCase(),
  };
}

/**
 * Resolve a click to the layout-chrome node it landed on, or null when it did not land on one.
 *
 * Page content wins outright: a `[data-jx-path]` ancestor means the runtime rendered this node from
 * the page document, and {@link file://./iframe-interaction.ts} already reports it as a normal
 * `hit`. Only when no page node claims the click does the nearest `[data-jx-layout-region]` — the
 * dimmed, frozen chrome the layout contributed — answer for it.
 */
export function layoutHitFor(target: EventTarget | null): LayoutHit | null {
  if (!(target instanceof Element)) {
    return null;
  }
  if (target.closest(STAMPED_SELECTOR)) {
    return null;
  }
  const el = target.closest("[data-jx-layout-region]");
  if (!(el instanceof HTMLElement)) {
    return null;
  }
  return {
    // An `HTMLElement`'s `className` is always the string form (only SVG's is an animated value).
    className: el.className,
    layoutFile: el.dataset.jxLayoutFile ?? "",
    layoutPath: parseJxPath(el.dataset.jxLayoutPath ?? "[]"),
    rect: rectFor(el),
    tagName: el.tagName.toLowerCase(),
  };
}

/**
 * The text a failed patch or render reports: the thrown value's `message` when it has one, the
 * value itself otherwise.
 */
function failureText(cause: unknown): string {
  const message = isNonNullObject(cause) && "message" in cause ? cause.message : undefined;
  return String(message ?? cause);
}

/** The edge-hold auto-scroll loop's last cursor, and the drag it belongs to. */
interface AutoScrollCursor {
  x: number;
  y: number;
  dragSeq: number;
  withCursor: boolean;
  src?: DragSrcKind;
  gen?: number;
}

/**
 * The two document APIs the `idle` sample reads, as a frame may or may not provide them. lib.dom
 * declares both unconditionally; happy-dom implements neither.
 */
interface IdleProbeDocument {
  getAnimations?: Document["getAnimations"];
  fonts?: FontFaceSet;
}

/** Set-key keys the patcher applies IN PLACE (never a subtree re-render) — safe under a live edit. */
const IN_PLACE_KEYS = new Set(["style", "textContent"]);

/**
 * Whether applying `forwardOps` would re-render/detach the element of the live edit session: any op
 * that is NOT an in-place set-key (style/text/event) whose affected node is an ancestor-or-self of
 * the active edit path. Structural ops affect the PARENT's children (any sibling churn under an
 * ancestor can reflow/replace the edited element's position), so their parent path is compared.
 */
export function patchDisturbsActiveEdit(
  forwardOps: JxDocOp[],
  redraws: (op: JxDocOp) => boolean = () => false,
): boolean {
  const activePath = getActivePath();
  if (!activePath) {
    return false;
  }
  for (const op of forwardOps) {
    let affected: JxPath;
    if (op.op === "set-key") {
      /* A text op is in place only on a node whose text is literal. On a bound one the patcher
         draws the node again (`textOpRedraws`), which detaches the element like any other
         re-render: an undo that put a binding back left the caret's block pointing at the element
         it replaced, and the next keystroke committed that element's stale text. */
      if ((IN_PLACE_KEYS.has(op.key) && !redraws(op)) || op.key.startsWith("on")) {
        continue;
      }
      affected = op.path;
    } else if (op.op === "move-child") {
      affected = op.fromParentPath;
      if (isAncestor(affected, activePath) || isAncestor(op.toParentPath, activePath)) {
        return true;
      }
      continue;
    } else {
      affected = op.parentPath;
    }
    if (isAncestor(affected, activePath)) {
      return true;
    }
  }
  return false;
}

/** Consecutive quiet animation frames before the frame declares itself settled (§13.5). */
export const IDLE_QUIET_FRAMES = 2;

/**
 * How long the idle watcher keeps sampling before it stops.
 *
 * A page with an endless animation never reaches two quiet frames, and a rAF loop that runs for the
 * life of the tab to prove it is not free. Giving up is safe because the last posted sample already
 * names the animation — the parent stays honestly "not idle" rather than being told a comfortable
 * lie.
 */
export const IDLE_WATCH_MAX_MS = 5000;

/**
 * How long after a failed image load a retry may still be in flight.
 *
 * `installCanvasImageRetry` re-fires at 150/300/450 ms; each further failure re-arms the window, so
 * a per-error grace comfortably covers the whole chain without encoding its schedule twice.
 */
export const IMAGE_RETRY_WINDOW_MS = 500;

/**
 * Drive a channel: render each `render` message into `container`, dropping stale generations, and
 * acknowledge with `renderComplete`/`renderError`. Exposed (rather than inlined in {@link boot}) so
 * tests can exercise it with a fake channel. Returns a teardown function.
 */
export function startCanvasIframe(opts: {
  channel: IframeChannel<IframeToParent, ParentToIframe>;
  container: HTMLElement;
}): () => void {
  const { channel, container } = opts;
  // A frame starts knowing no versions; the host posts the map before the first render.
  assetVersions = {};
  assetRevisions = {};
  liveAssets = null;
  let handle: RenderHandle | null = null;
  // Disposer for the live render's dataScope re-post effect (see the render handler); stopped
  // Alongside the handle so a superseded render's refs can't keep posting.
  let stopDataScopeWatch: (() => void) | null = null;
  let latestGen = -1;
  /** A `siteStyleUpdate` that arrived after the newest render message, while that render builds. */
  let newerSiteStyle: { siteStyle: JxStyle | null; media: Record<string, string> } | null = null;
  /** Write that update over the style a commit just wrote, which is the older of the two. */
  const reapplyNewerSiteStyle = () => {
    if (newerSiteStyle) {
      applySiteStyle(newerSiteStyle.siteStyle, newerSiteStyle.media);
      newerSiteStyle = null;
    }
  };
  // The root's language as the frame booted it, which a render with no language goes back to.
  const localeBaseline = captureLocaleBaseline(container.ownerDocument);
  // The raw page doc the current DOM was rendered from — the patch source-of-truth. `renderedGen`
  // Tracks which generation it (and the DOM) reflect, so patches for an in-flight/superseded render
  // Are handled correctly rather than applied against the wrong tree.
  let shadowDoc: JxMutableNode | null = null;

  /**
   * End the live edit session because its block is about to be drawn again, by a patch or by a
   * whole render.
   *
   * What the block holds that the document has not seen is committed on the way out; a block that
   * holds nothing new is only released. The difference is an undo, or any write that moved the
   * block: the document this session's path was counted in is the one being replaced, and
   * committing what the block still shows would write it at that path in the NEW document. That is
   * the undone text put straight back, or, after a merge the canvas had to draw as a whole render,
   * the removed block's text written over the block that took its index. The shadow document is the
   * measure, read before the patch or the render is folded into it.
   */
  const releaseActiveEdit = (): void => {
    const editing = getActivePath();
    if (editing && shadowDoc && activeBlockHolds(getNodeAtPath(shadowDoc, editing))) {
      abandonEditing();
    } else {
      stopEditing();
    }
  };
  /**
   * The frame's repeater rows (studio.md §4.5): which row of each repeater is active, the row cap
   * and the sample items, as the host last named them. Outlives a render, which is what keeps the
   * active row where the author put it across one; each render keeps its own drawn state beside it
   * (`IframeRenderCtx.rows`), sharing this one's map of active rows.
   */
  const rowView = newRowView();
  /** The editing host's `forget`, handed over by the inline-edit bridge once it has one. */
  let forgetEditHost: (() => void) | null = null;
  /**
   * Block paths whose commit was posted by a row that is no longer the active one, and whose echo
   * is therefore still on its way.
   *
   * An echoed op describes DOM the caret already produced, so the patcher leaves the addressable
   * element alone. Once another row has been made active, the element at that path is a DIFFERENT
   * row's, which never held the edit: skipped as an echo it would go on showing the old template,
   * and the next commit from it would write that over the edit just made. The next echo of such a
   * path is applied as any other patch is. Cleared by a full render, which draws everything anew.
   */
  const strandedEchoes = new Set<string>();

  /**
   * End the caret session because its row is about to stop being the active one. The block's
   * element stays in the document, as an echo row's, so the editing host is told to forget it too.
   */
  const endEditForRows = (): void => {
    const editing = getActivePath();
    if (editing) {
      const holdsNothingNew =
        shadowDoc !== null && activeBlockHolds(getNodeAtPath(shadowDoc, editing));
      releaseActiveEdit();
      if (!holdsNothingNew && enclosingRepeaterPaths(editing).length > 0) {
        strandedEchoes.add(serializeJxPath(editing));
      }
    }
    forgetEditHost?.();
  };

  /**
   * What follows a change of active row, or a list redrawing itself: everything that is found by
   * `data-jx-path` and kept on the element it finds. The open popover and dialog are drawn on the
   * element their path names, which is now another row's, and the new active row's inline elements
   * need what their nodes hold stamped on them before a commit can rebuild their block.
   */
  const settleRows = (): void => {
    /* First, because it draws: a row a list added from a template a patch has since changed is
       drawn again from the document, and everything below is found on what that leaves. */
    if (shadowDoc && renderCtx) {
      redrawStaleRows(shadowDoc, container, renderCtx);
    }
    applyCanvasPopoverOpen(container, popoverOpen);
    applyCanvasDialogOpen(container, dialogOpen);
    if (shadowDoc && isEditableMode(currentMode)) {
      stampKept(container, shadowDoc, isEditableBlock);
    }
    // The rows a list just drew carry no status yet.
    statusSoon();
    armIdleWatch();
  };

  /**
   * A press in an echo row makes it the active row (studio.md §4.5): the caret session ends, the
   * two rows' stamps are renamed, and the host is told, once per repeater whose row changed. Runs
   * on `pointerdown`, ahead of the editing host's own listener and of the click, so the caret and
   * the `hit` both find the pressed element under its path. Only where the canvas is edited.
   */
  const promotePressedRow = (target: EventTarget | null, extending = false): void => {
    if (!renderCtx || !isEditableMode(currentMode) || !(target instanceof Element)) {
      return;
    }
    /* A Shift press with a caret in a block extends that selection, and a selection never
       reaches into another row (`keepSelectionOutOfEchoRows`). Promoting the pressed row would
       end the session and leave the highlight in one row and the selected block in another. */
    if (extending && isEditing()) {
      return;
    }
    if (nearestStampedEl(target)?.dataset.jxEchoPath === undefined) {
      return;
    }
    endEditForRows();
    const changed = promoteRowAt(target, container, renderCtx.rows) ?? [];
    settleRows();
    for (const { path, row } of changed) {
      channel.post({ kind: "rowActivated", path, row });
    }
  };
  let renderedGen = -1;
  /**
   * This frame's view of its tab's remote data (studio.md §4.5). An answer this frame's own lookup
   * produced goes to the host, which is who keeps it for every later render and every other frame
   * of the tab.
   */
  const remote = newRemoteStore(
    (key, result, session) => {
      channel.post({ key, kind: "remoteSettled", result, session });
    },
    () => {
      statusSoon();
    },
  );
  /** Whether the live render was given remote data, and so reports where its bindings stand. */
  let reportsStatus = false;
  /** The `state` of the document the live render was built from: which entries are remote. */
  let renderedState: JxDocument["state"];
  /** The last report posted, as text: an unchanged one is not posted again. */
  let lastStatus = "";
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Mark every binding with where it stands and tell the host (studio.md §4.5). The marks are
   * attributes on nodes a render, a patch and a list redrawing itself each replace, so this runs
   * after all three, and after every answer.
   */
  const reportStatus = (): void => {
    if (!handle || !renderCtx || !shadowDoc || !reportsStatus || !isEditableMode(currentMode)) {
      return;
    }
    const raw = shadowDoc;
    const { defs, rows } = renderCtx;
    const entries = entryStatuses(remote, defs, renderedState);
    const bindings = stampStatuses(container, {
      failureOf: (chip, source) => {
        // A chip in a row was drawn with the row's scope; any other with the document's.
        const scope = (chip instanceof HTMLElement ? rows.scopes.get(chip) : undefined) ?? defs;
        try {
          // Evaluated for whether it throws: what it answers is already on the canvas, or is not.
          void evaluateTemplateValue(source, scope);
          return null;
        } catch (error) {
          return failureText(error);
        }
      },
      nodeAt: (path) => getNodeAtPath(raw, path),
      unresolved: inheritedStatuses(entries, renderedState),
    });
    const text = JSON.stringify([entries, bindings]);
    if (text !== lastStatus) {
      lastStatus = text;
      channel.post({ bindings, entries, gen: renderedGen, kind: "bindingStatus" });
    }
  };
  /**
   * {@link reportStatus}, once this turn's work is done. A task and not a microtask: an answer is
   * written to its entry a microtask after it settles, and a list that reads it redraws a microtask
   * after that.
   */
  function statusSoon(): void {
    if (statusTimer !== null || !reportsStatus) {
      return;
    }
    statusTimer = setTimeout(() => {
      statusTimer = null;
      reportStatus();
    }, 0);
  }
  // The mode of the LIVE render — gates the interactive surfaces (inline editing, insert zones,
  // Grab-drags) that only design/edit modes own. Adopted alongside shadowDoc.
  let currentMode: CanvasMode = "design";
  /** The live render's entry-state key (studio.md §22.5), or null when it draws no live entry. */
  let entryRoot: string | null = null;
  /**
   * The popover the artboard is drawing open, as a serialized path, or null.
   *
   * Kept here rather than read back off the DOM because it has to survive a patch: an `attributes`
   * op routes through `replaceSubtree`, which rebuilds the element and takes the attribute with it,
   * and the frame must be able to put it back without a round trip to the host.
   */
  let popoverOpen: string | null = null;
  let dialogOpen: string | null = null;
  /* The host's chord table. Empty until the first `keymap` message, which the host posts on
     `ready` — before any render, so there is nothing to type into during the gap. An empty table
     forwards nothing, which is the honest cold-start answer: the frame does not guess at what the
     parent might bind, and it never `preventDefault`s a key it cannot name. */
  let forwardTable: ForwardTable = NO_TABLE;
  // The current render's retained context (scope/mapping), used to render subtrees for structural
  // Patches. Set together with `shadowDoc`, so it's non-null whenever a patch is applied.
  let renderCtx: IframeRenderCtx | null = null;

  // Cross-frame drag session (Phase 4c). `dragStart` records the source kind + the gen the session
  // Began against; dragMove/drop tag every reply with both so the parent can stale-gate them.
  let dragSrc: DragSrcKind | null = null;
  let dragGen = -1;
  // The parent-session id (from dragStart), so NATIVE drag events routed into this frame can post
  // DragOver/dropResult tagged for the parent's seq gate.
  let sessionSeq = -1;

  // ─── Auto-scroll (commit 6) — a SELF-SUSTAINING rAF loop. When a dragMove lands in an edge band,
  // The loop each frame scrolls the viewport AND re-hit-tests the CACHED cursor (elementFromPoint is
  // Viewport-relative, so the same x,y now resolves to a different node after the scroll) and re-posts
  // The over-preview. It is NOT driven by dragMove (the pointer is stationary at an edge-hold). Stops
  // On: band exit (next dragMove, dir 0), drop/dragEnd/dragCancel, or scroll extent reached (scrollY
  // Unchanged). The win/rAF body is the only uncovered line; scrollDirection is PURE + unit-tested.
  let autoScrollFrame = 0;
  // The cached edge-hold cursor. For a flow-3 (iframe-driven) drag it also carries the drag `src`
  // (the parent never posts a dragStart, so `dragSrc`/`dragGen` are null) and `withCursor`, so the
  // Loop re-posts dragOver WITH the cursor to keep the parent's ghost tracking during an edge-hold
  // (the parent has no pointer of its own then). Parent-driven flows (1/2/4) leave `src` undefined
  // And `withCursor` false — the tick falls back to `dragSrc`/`dragGen` and the parent moves the
  // Ghost from its own raw pointer.
  let autoScrollCursor: AutoScrollCursor | null = null;
  const win = container.ownerDocument.defaultView;

  function stopAutoScroll(): void {
    if (autoScrollFrame && win) {
      win.cancelAnimationFrame(autoScrollFrame);
    }
    autoScrollFrame = 0;
    autoScrollCursor = null;
  }

  function autoScrollTick(): void {
    autoScrollFrame = 0;
    // Flow 3 supplies its own src on the cached cursor; flows 1/2/4 use the session's dragSrc.
    const src = autoScrollCursor?.src ?? dragSrc;
    if (!win || !autoScrollCursor || !src || !shadowDoc) {
      return;
    }
    const dir = scrollDirection(autoScrollCursor.y, win.innerHeight);
    if (dir === 0) {
      return;
    }
    const before = win.scrollY;
    win.scrollBy(0, dir * AUTO_SCROLL_STEP);
    if (win.scrollY === before) {
      // Scroll extent reached — nothing more to reveal, so stop the loop.
      return;
    }
    const preview = previewAt(autoScrollCursor, src, shadowDoc, container.ownerDocument);
    const over: DragOverMsg = {
      dragSeq: autoScrollCursor.dragSeq,
      gen: autoScrollCursor.gen ?? dragGen,
      kind: "dragOver",
      preview,
    };
    // Flow 3 (withCursor) re-posts the cursor so the parent keeps tracking the ghost at an edge-hold.
    if (autoScrollCursor.withCursor) {
      over.cursor = { x: autoScrollCursor.x, y: autoScrollCursor.y };
    }
    channel.post(over);
    autoScrollFrame = win.requestAnimationFrame(autoScrollTick);
  }

  /**
   * (Re)evaluate auto-scroll for a dragMove cursor: arm the loop in a band, stop it outside. The
   * optional `flow3` carries the iframe-driven drag's src/gen (and forces the cursor to be
   * re-posted during edge-holds); parent-driven flows pass nothing and the loop uses
   * `dragSrc`/`dragGen`.
   */
  function updateAutoScroll(
    cursor: { x: number; y: number },
    dragSeq: number,
    flow3?: { src: DragSrcKind; gen: number },
  ): void {
    if (!win || scrollDirection(cursor.y, win.innerHeight) === 0) {
      stopAutoScroll();
      return;
    }
    const next: AutoScrollCursor = { dragSeq, withCursor: flow3 != null, x: cursor.x, y: cursor.y };
    if (flow3) {
      next.gen = flow3.gen;
      next.src = flow3.src;
    }
    autoScrollCursor = next;
    if (!autoScrollFrame) {
      autoScrollFrame = win.requestAnimationFrame(autoScrollTick);
    }
  }

  // Report pointer hit/hover (resolved to data-jx-path) to the parent, which owns selection +
  // Overlays — the cross-origin bridge means the parent never reads our DOM directly. The shadow-doc
  // Accessor feeds the insertion "+" zone computation hung off the same pointermove (the parent
  // Draws the clickable "+" and runs the slash-menu → mutateInsertNode flow on click).
  /* Whether the chip under the last press stood in a block that already held the caret, read
     before the press moves the caret there (studio.md §6.9). */
  let pressedChipActive = false;
  /* A middle-button drag over the page pans the host's stage (studio.md §4.3). The artboard moves
     with the pointer, so only screen-space deltas mean anything: the frame relays them. Registered
     ahead of the interaction's and the editable root's capture listeners, which it pre-empts. */
  const panDoc = container.ownerDocument;
  const onPanDown = (e: PointerEvent) => {
    if (e.button !== 1 || !PAN_MODES.has(currentMode)) {
      return;
    }
    channel.post({ kind: "paneFocus" });
    e.preventDefault();
    e.stopImmediatePropagation();
    const root = panDoc.documentElement;
    root.setPointerCapture(e.pointerId);
    root.style.cursor = "grabbing";
    let lastX = e.screenX;
    let lastY = e.screenY;
    channel.post({ dx: 0, dy: 0, kind: "forwardPan", phase: "start" });
    const onMove = (ev: PointerEvent) => {
      channel.post({
        dx: ev.screenX - lastX,
        dy: ev.screenY - lastY,
        kind: "forwardPan",
        phase: "move",
      });
      lastX = ev.screenX;
      lastY = ev.screenY;
    };
    const onEnd = () => {
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerup", onEnd);
      root.removeEventListener("pointercancel", onEnd);
      root.style.cursor = "";
      channel.post({ dx: 0, dy: 0, kind: "forwardPan", phase: "end" });
    };
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerup", onEnd);
    root.addEventListener("pointercancel", onEnd);
  };
  const onPanAux = (e: MouseEvent) => {
    if (e.button === 1 && PAN_MODES.has(currentMode)) {
      e.preventDefault();
    }
  };
  panDoc.addEventListener("pointerdown", onPanDown, true);
  panDoc.addEventListener("auxclick", onPanAux, true);
  const stopInteraction = startInteraction(channel, container.ownerDocument, {
    getGen: () => renderedGen,
    getMode: () => currentMode,
    getShadowDoc: () => shadowDoc,
    onClick: (target) => {
      const click = isEditableMode(currentMode) ? tagClickAt(target, pressedChipActive) : null;
      if (click) {
        channel.post({ kind: "tagClick", ...click });
      }
    },
    onPress: (target, extending) => {
      pressedChipActive = chipBlockActive(target);
      promotePressedRow(target, extending);
    },
  });
  // A canvas override redraws the input. Wait for the native commit so a keystroke
  // Neither loses the caret nor interrupts an IME composition.
  const onStateInput = (event: Event) => {
    const input = event.target;
    if (
      !isEditableMode(currentMode) ||
      !shadowDoc ||
      !(input instanceof HTMLInputElement) ||
      (input.type !== "text" && input.type !== "search")
    ) {
      return;
    }
    const stamp = stampedPathOf(input);
    if (stamp === undefined) {
      return;
    }
    const path = parseJxPath(stamp);
    const node = getNodeAtPath(shadowDoc, path);
    if (isNodeObject(node) && node.tagName === "input" && isRef(node.value)) {
      channel.post({ gen: renderedGen, kind: "stateInput", path, value: input.value });
    }
  };
  container.addEventListener("change", onStateInput, true);
  // Report clicks that land on LAYOUT chrome. The interaction wiring above only knows about
  // `[data-jx-path]` nodes, and layout chrome has none — so this is the listener that makes "My
  // Site" in the header answer a click at all. It runs in CAPTURE alongside the interaction click
  // Handler; the two are disjoint by construction (`layoutHitFor` refuses anything a page node
  // Claims), so exactly one of them posts per click.
  const onLayoutClick = (e: Event) => {
    if (currentMode !== "design" && currentMode !== "edit") {
      return;
    }
    const hit = layoutHitFor(e.target);
    if (hit) {
      channel.post({ hit, kind: "layoutHit" });
    }
  };
  container.ownerDocument.addEventListener("click", onLayoutClick, true);
  // Forward global-shortcut keystrokes to the parent — its shortcut handler is bound to the editor
  // Document, so without this they'd be swallowed whenever focus is inside the canvas iframe.
  // `isEditing` is the real "is a caret session live" predicate: the canvas root is PERMANENTLY
  // Contenteditable, so "the target is editable" is true even with no session, and the clipboard
  // Chords have to be split on the session — not on editability — to reach the right owner.
  const stopKeyForwarding = startKeyForwarding(
    channel,
    container.ownerDocument,
    isEditing,
    () => forwardTable,
  );
  // Space arms the host's stage pan; it is no chord, so the table above never forwards it.
  const stopPanKeyReport = startPanKeyReport(
    channel,
    container.ownerDocument,
    isEditing,
    () => currentMode,
  );
  // Run inline editing (contenteditable) here, posting committed/split/insert results to the parent.
  // The shadow-doc accessor gates prop-bound sessions on the RAW instance prop value (template/$ref
  // Valued props render display sugar and must not be plain-text edited).
  const stopInlineEdit = startIframeInlineEdit(channel, container, {
    getMode: () => currentMode,
    getShadowDoc: () => shadowDoc,
    getTagTitles: () => rowView.titles,
    onRoot: (forget) => {
      forgetEditHost = forget;
    },
  });
  // Bridge the engine's slash menu to the parent's own menu (show/nav/select over the channel).
  const stopSlashBridge = startIframeSlashBridge(channel, container.ownerDocument);
  // Auto-recover canvas images that 404 on a cold first render (component <img>s created in
  // ConnectedCallback fire late, before the loopback server is warm). Re-fires the failed request a
  // Few times — what the manual data-sidebar "Refresh" does, but without a full re-render.
  const stopImageRetry = installCanvasImageRetry(container);

  // ─── Content-height auto-sizing ─────────────────────────────────────────────
  // Measure the content height and post it so the host sizes the iframe to fit — the canvas then never
  // Scrolls internally (the parent overlay can't follow an internal scroll, and every node stays inside
  // The iframe box so it's hit-testable). The runtime transposes viewport units to container units, so
  // This converges instead of feeding back; `MAX` is a backstop if some unit slips through. `container`
  // Is `#jx-canvas-root`, which overflows the fixed-size query container freely, so its scrollHeight is
  // The true content height.
  const MAX_CANVAS_HEIGHT = 30_000;
  let lastPostedHeight = -1;
  /**
   * The bottom edge of the open popover, relative to the container, or 0 when none is open.
   *
   * A popover is positioned, so it contributes nothing to `scrollHeight` and moves no ancestor box
   * — which is why the `ResizeObserver` below never fires for one. It cannot feed back into an
   * ever-growing height either: it is contained by the canvas's FIXED-SIZE query container, so
   * growing the frame does not move it.
   */
  function openPopoverBottom(): number {
    // Both overlay kinds: a dialog shown in place is positioned by the same forced rule.
    const panels = container.querySelectorAll(
      "[data-jx-popover][data-jx-popover-open], dialog[data-jx-dialog-open]",
    );
    const root = rectOf(container);
    let bottom = 0;
    for (const panel of panels) {
      bottom = Math.max(bottom, rectOf(panel).bottom - root.top);
    }
    return bottom;
  }

  function postContentHeight(): void {
    const content = Math.max(container.scrollHeight, openPopoverBottom());
    const measured = Math.min(content, MAX_CANVAS_HEIGHT);
    if (measured > 0 && Math.abs(measured - lastPostedHeight) >= 1) {
      lastPostedHeight = measured;
      // A component-definition root (marked by makeStamper) is a fragment, not a page — tell the host
      // So it can drop its 480px iframe floor and let a short component hug its content.
      const root = container.firstElementChild;
      const fragment = root instanceof HTMLElement && root.dataset.jxDefinitionRoot !== undefined;
      channel.post({ fragment, height: measured, kind: "contentHeight" });
      // The content box moved, so fonts/animations/images may not be where they were.
      armIdleWatch();
    }
  }
  const ResizeObs = win?.ResizeObserver;
  const heightObserver = ResizeObs ? new ResizeObs(() => postContentHeight()) : null;

  // ─── Cross-realm quiescence ─────────────────────────────────────────────────
  // The frame answers "have I settled?" instead of being polled (§13.5). Nothing in the
  // Parent realm can look inside a cross-origin frame, so the alternative was `wait: {ms}` — and 115
  // Of those were 115 places a slow subsystem got answered with +500 ms and the wrong picture was
  // Accepted. Sampling lives HERE, next to the render that changes the answer.
  const frameDoc = container.ownerDocument;
  let idleFrame = 0;
  let quietFrames = 0;
  let idleDeadline = 0;
  let lastIdleKey = "";
  /** Images whose load failed, and the moment `installCanvasImageRetry` can no longer be waiting. */
  const retryingImages = new Map<HTMLImageElement, number>();

  /**
   * Images with a retry still outstanding.
   *
   * `installCanvasImageRetry` re-fires at 150/300/450 ms and bounds itself at three attempts, so an
   * error puts the image back in flight for at most that long; each further error extends the
   * window. Only the app knows this is pending — a `<img>` mid-retry looks exactly like one that
   * settled broken.
   */
  function pendingImageRetries(): number {
    const now = Date.now();
    for (const [img, deadline] of retryingImages) {
      if (deadline <= now) {
        retryingImages.delete(img);
      }
    }
    return retryingImages.size;
  }

  function sampleIdle(): Extract<IframeToParent, { kind: "idle" }> {
    const probe: IdleProbeDocument = frameDoc;
    const running = probe.getAnimations?.().filter((a) => a.playState === "running").length ?? 0;
    return {
      animations: running,
      fonts: probe.fonts ? probe.fonts.status === "loaded" : true,
      gen: renderedGen,
      images: pendingImageRetries(),
      kind: "idle",
    };
  }

  function idleTick(): void {
    idleFrame = 0;
    const sample = sampleIdle();
    const key = `${sample.gen}|${sample.fonts}|${sample.animations}|${sample.images}`;
    const changed = key !== lastIdleKey;
    if (changed) {
      lastIdleKey = key;
      channel.post(sample);
    }
    const quiet = sample.fonts && sample.animations === 0 && sample.images === 0;
    quietFrames = quiet ? (changed ? 1 : quietFrames + 1) : 0;
    // Two consecutive quiet frames, then stop — the state is stable and any change re-arms us.
    if (quietFrames >= IDLE_QUIET_FRAMES) {
      /* Measure once more now that the box has stopped moving. A CSS TRANSITION changes the content
         height over time, and the two observers that normally catch that both miss the end of one:
         `postContentHeight` fires at the START (from whatever changed the DOM) and reads a height
         the transition has not reached, and the ResizeObserver stops firing once the box settles —
         so the last value posted is a mid-flight one. A closing popover left a 141px component in a
         480px frame exactly this way.

         Deduped by `lastPostedHeight`, so the common case posts nothing, and it terminates: this
         post arms the watcher, the next settle measures the same height, and nothing is posted. */
      postContentHeight();
      return;
    }
    // A page with a genuinely endless animation never goes quiet. Give up rather than burn a rAF
    // Loop forever: the last posted sample already NAMES the animation, which is the honest answer.
    if (Date.now() >= idleDeadline) {
      return;
    }
    idleFrame = win ? win.requestAnimationFrame(idleTick) : 0;
  }

  /** Something changed the frame's DOM or assets — re-sample until it is quiet again. */
  function armIdleWatch(): void {
    quietFrames = 0;
    idleDeadline = Date.now() + IDLE_WATCH_MAX_MS;
    if (!idleFrame && win) {
      idleFrame = win.requestAnimationFrame(idleTick);
    }
  }

  const onImageError = (event: Event): void => {
    // Only a failure `installCanvasImageRetry` will retry is pending; an empty source settles broken.
    if (event.target instanceof HTMLImageElement && isRetryableImage(event.target)) {
      retryingImages.set(event.target, Date.now() + IMAGE_RETRY_WINDOW_MS);
      armIdleWatch();
    }
  };
  const onImageLoad = (event: Event): void => {
    if (event.target instanceof HTMLImageElement && retryingImages.delete(event.target)) {
      armIdleWatch();
    }
  };
  // Capture: neither `error` nor `load` bubbles from an <img>.
  container.addEventListener("error", onImageError, true);
  container.addEventListener("load", onImageLoad, true);
  armIdleWatch();
  // Observed only once the quiescence state above exists: a reflow arms the watcher.
  heightObserver?.observe(container);

  // ─── Wheel forwarding (canvas zoom/pan) ─────────────────────────────────────
  // The iframe is sized to its content (never scrolls itself), so wheel events over it are meant for
  // The parent canvas: ctrl/cmd+wheel = zoom, plain = pan. A cross-origin OOPIF doesn't bubble wheel to
  // The parent, so forward the deltas + modifiers + cursor; the host redispatches to its wheel handler.
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    channel.post({
      ctrlKey: e.ctrlKey,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      kind: "forwardWheel",
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      x: e.clientX,
      y: e.clientY,
    });
  };
  container.ownerDocument.addEventListener("wheel", onWheel, { passive: false });

  // ─── Native drag routing (flows 1/2/4 over the canvas) ─────────────────────
  // Chromium delivers native dragover/drop to the frame UNDER THE CURSOR, so once a
  // Parent-originated drag (palette / layers / ⠿ handle) crosses onto the canvas the parent stops
  // Seeing dragover — it can't forward dragMove, and cross-origin nothing preventDefaults here,
  // Giving the "not allowed" cursor and a dead drop. So handle the native stream directly: while a
  // Parent session is live (dragSrc set), accept the drag, post dragOver previews from OUR
  // ClientX/y (already iframe-local — no rect conversion), and on drop post the authoritative
  // DropResult. The cursor rides on dragOver so the parent can keep its ghost tracking (it has no
  // Pointer stream of its own while the drag is over this frame).
  //
  // A native stream arriving with NO session yet (dragSrc null) is a parent drag that crossed onto
  // The canvas before the parent could bind a host (it never sees a cursor inside the iframe rect) —
  // Post nativeDragEnter so the bridge binds the session here. Throttled: dragover fires
  // Continuously (~350ms even stationary), and an unclaimable stream (e.g. an OS file drag) would
  // Otherwise spam the channel forever.
  const NATIVE_ENTER_REPOST_MS = 300;
  let lastNativeEnterPost = 0;

  // Flow 5: an OS file drag. There is no parent session to bind and never will be — the parent
  // Never saw the gesture start. Accept it here (preventDefault, or the browser shows "not allowed"
  // And swallows the drop) and post geometry; the parent uploads and mutates. stopPropagation keeps
  // The event away from the contenteditable root, which would otherwise let the browser insert its
  // Own blob: <img> alongside our mutation.
  const postFileDragGeometry = (e: DragEvent, kind: "fileDragOver" | "fileDrop") => {
    e.preventDefault();
    e.stopPropagation();
    const cursor = { x: e.clientX, y: e.clientY };
    const doc = container.ownerDocument;
    const targetEl = resolveDropTarget(cursor.x, cursor.y, doc);
    const hit = targetEl ? fileDropHitFor(targetEl, shadowDoc) : null;
    const preview = shadowDoc
      ? targetEl
        ? computeDropInstruction(targetEl, cursor.y, shadowDoc, FILE_DRAG_SRC)
        : resolveBlankCanvasDrop(cursor.x, cursor.y, doc, shadowDoc, FILE_DRAG_SRC)
      : null;
    if (kind === "fileDragOver") {
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
      channel.post({ hit, kind: "fileDragOver", preview });
      return;
    }
    channel.post({ files: [...(e.dataTransfer?.files ?? [])], hit, kind: "fileDrop", preview });
  };

  const onNativeDragOver = (e: DragEvent) => {
    if (!dragSrc) {
      if (isExternalFileDrag(e)) {
        postFileDragGeometry(e, "fileDragOver");
        return;
      }
      const now = Date.now();
      if (now - lastNativeEnterPost >= NATIVE_ENTER_REPOST_MS) {
        lastNativeEnterPost = now;
        channel.post({ kind: "nativeDragEnter" });
      }
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }
    const cursor = { x: e.clientX, y: e.clientY };
    const preview = shadowDoc
      ? previewAt(cursor, dragSrc, shadowDoc, container.ownerDocument)
      : null;
    channel.post({ cursor, dragSeq: sessionSeq, gen: dragGen, kind: "dragOver", preview });
    updateAutoScroll(cursor, sessionSeq);
  };
  const onNativeDrop = (e: DragEvent) => {
    if (!dragSrc) {
      if (isExternalFileDrag(e)) {
        postFileDragGeometry(e, "fileDrop");
      }
      return;
    }
    e.preventDefault();
    const cursor = { x: e.clientX, y: e.clientY };
    const preview = shadowDoc
      ? previewAt(cursor, dragSrc, shadowDoc, container.ownerDocument)
      : null;
    channel.post({
      dragSeq: sessionSeq,
      gen: dragGen,
      instruction: preview?.instruction ?? null,
      kind: "dropResult",
      targetPath: preview?.targetPath ?? null,
    });
    dragSrc = null;
    dragGen = -1;
    sessionSeq = -1;
    stopAutoScroll();
  };
  // A file drag that leaves the frame entirely (relatedTarget escapes the document) clears the
  // Parent's overlay. Inner dragleaves fire constantly as the cursor crosses elements, so they are
  // Filtered out — otherwise the affordance would flicker on every element boundary.
  const onNativeDragLeave = (e: DragEvent) => {
    if (!dragSrc && isExternalFileDrag(e) && !e.relatedTarget) {
      channel.post({ kind: "fileDragLeave" });
    }
  };
  container.ownerDocument.addEventListener("dragenter", onNativeDragOver, true);
  container.ownerDocument.addEventListener("dragover", onNativeDragOver, true);
  container.ownerDocument.addEventListener("dragleave", onNativeDragLeave, true);
  container.ownerDocument.addEventListener("drop", onNativeDrop, true);

  const off = channel.onMessage((msg) => {
    if (msg.kind === "measure") {
      const { hidden, hits } = measureHits(msg.paths, container.ownerDocument);
      channel.post({ hidden, hits, kind: "geometry", reqId: msg.reqId });
      return;
    }
    if (msg.kind === "evalExpr") {
      // Live expression preview (M6): evaluate against the LIVE render's resolved scope — but only
      // The render the request targeted. A stale/ahead gen gets an empty reply (never values from
      // The wrong scope); the parent additionally gen-gates the reply against its own state.
      const results =
        msg.gen === renderedGen && renderCtx && shadowDoc
          ? evaluateLiveExprs(
              msg.exprs,
              renderCtx.defs,
              shadowDoc,
              msg.contextPath,
              renderCtx.rows.active,
            )
          : [];
      channel.post({ gen: msg.gen, kind: "evalResult", reqId: msg.reqId, results });
      return;
    }
    if (msg.kind === "evalTemplate") {
      /* The tag popover's values (studio.md §6.9): evaluated in the scope the node at `path` was
         drawn with, a row's own on its active row, and only against the render the request names. */
      const ctx = msg.gen === renderedGen ? renderCtx : null;
      let scope = ctx?.defs;
      const asked = ctx ? (msg.path ?? []) : [];
      for (let depth = asked.length; depth > 0; depth -= 1) {
        const el = elementForPath(container, asked.slice(0, depth));
        const drawn = el ? ctx?.rows.scopes.get(el) : undefined;
        if (drawn) {
          scope = drawn;
          break;
        }
      }
      const reply: Extract<IframeToParent, { kind: "templateResult" }> = {
        gen: msg.gen,
        kind: "templateResult",
        reqId: msg.reqId,
        results: scope ? evaluateTemplates(msg.templates, scope, msg.formulas) : [],
      };
      if (msg.repeater) {
        reply.rows = ctx ? rowCountOf(container, msg.repeater) : null;
      }
      channel.post(reply);
      return;
    }
    if (msg.kind === "patch") {
      const { gen } = msg;
      if (gen < renderedGen) {
        /* BEHIND, and that is now said out loud rather than dropped.
           "A newer full render already supersedes this edit" is only true when the generation the
           patch carries came from the stage THIS frame is mounted on. It did not while
           `postPatchToHosts` took a single `gen` and fanned it to every host rendering the tab: one
           document displayed in two panes meant whichever pane had rendered more recently held the
           higher `renderedGen` and silently stopped applying patches, with a wrong picture on screen
           and not one counter moving. The parent resolves the generation per host now, so reaching
           here means the frame really is behind — an escalation, which repaints exactly this pane
           and records the reason in `__jxCanvasPerf`. */
        channel.post({ gen, kind: "patchError", message: "patch-behind-render" });
        return;
      }
      if (gen > renderedGen || !shadowDoc || !renderCtx) {
        // The render this patch targets hasn't landed yet; let the parent escalate to a full render.
        channel.post({ gen, kind: "patchError", message: "patch-ahead-of-render" });
        return;
      }
      // A structural/subtree op that re-renders the active block (or an ancestor) DETACHES the
      // Element the engine holds, so the block has to be released before the patch lands. But the
      // Caret must not be released with it: remember where it is in DOCUMENT coordinates — a block
      // Path plus a character offset — which survives the DOM underneath being rebuilt.
      //
      // This is what makes a remote co-author's edit, or a patch from any other surface, land
      // Without throwing the local writer out of their sentence.
      // An ECHOED op cannot disturb the edit — it IS the edit, already in the DOM. It must be
      // Excluded from the disturbance check as well as from the DOM write: a rich commit emits
      // `set-key children` at the active path, `children` is not an in-place key, so the check
      // Would tear the block down on the caret's own idle tick — committing again on the way out
      // And re-entering the commit→patch cycle. The caret would vanish every time you paused.
      /* Less the echoes a row change stranded: the element at such a path is another row's now,
         and has to be drawn like every other row (see `strandedEchoes`). */
      const echoPaths = (msg.echoPaths ?? []).filter(
        (p) => !strandedEchoes.delete(serializeJxPath(p)),
      );
      const echoed = new Set(echoPaths.map((p) => serializeJxPath(p)));
      const foreignOps =
        echoed.size === 0
          ? msg.forwardOps
          : msg.forwardOps.filter(
              (op) => !(op.op === "set-key" && echoed.has(serializeJxPath(op.path))),
            );
      const disturbs =
        isEditing() && patchDisturbsActiveEdit(foreignOps, (op) => textOpRedraws(op, container));
      const caret = disturbs ? captureDocSelection(container, isEditableBlock) : null;
      if (disturbs) {
        /* The block is about to be drawn again. What it holds that the document has not seen is
           committed on the way out; a block that holds nothing new is only released. The
           difference is an undo: its patch rewrites this very block, and committing what the
           block still shows would write the undone text straight back over it. The shadow
           document is the measure, read before this patch is folded into it. */
        releaseActiveEdit();
      }
      try {
        applyIframePatch(
          shadowDoc,
          msg.forwardOps,
          container,
          renderCtx,
          echoPaths,
          msg.redrawPaths,
        );
        /* An `attributes` op routes through `replaceSubtree`, which rebuilds the element and takes
           `data-jx-popover-open` with it — so a style edit on the open panel would close it under
           the author's hands. Idempotent, so paying for it on every patch is a no-op. */
        applyCanvasPopoverOpen(container, popoverOpen);
        applyCanvasDialogOpen(container, dialogOpen);
        // Put the caret back where the author left it. Restoring the SELECTION re-activates the
        // Block through the editing host's own selectionchange path — there is no separate
        // "re-enter" step, because a caret in a block IS the edit.
        if (caret) {
          restoreDocSelection(container, caret);
        }
        channel.post({ gen, kind: "patchComplete" });
        // A node the patch drew again lost the status it carried.
        statusSoon();
        armIdleWatch();
      } catch (error) {
        channel.post({ gen, kind: "patchError", message: failureText(error) });
      }
      return;
    }
    if (msg.kind === "entryState") {
      /* The entry's fields changed (studio.md §22.5). Assigning the key of the live scope re-runs
         every binding that reads it, the page's title and byline included, and touches no other
         DOM, so a caret in the entry's body or in another field stays where it is. A frame whose
         render cannot take it reports that, and the host redraws it instead. */
      const { gen } = msg;
      if (gen !== renderedGen || !renderCtx || entryRoot === null) {
        channel.post({ gen, kind: "patchError", message: "entry-state-not-live" });
        return;
      }
      renderCtx.defs[entryRoot] = msg.value;
      channel.post({ gen, kind: "patchComplete" });
      return;
    }
    if (msg.kind === "styleUpdate") {
      // Stylebook live style edit: swap the ROOT's style and re-run the runtime's style applier —
      // One reapply regenerates the whole scoped-CSS cascade (real @media included) without a
      // Re-render. A stale gen is dropped; the superseding render carries the same style.
      if (msg.gen !== renderedGen || !shadowDoc) {
        return;
      }
      shadowDoc.style = msg.style;
      const rootEl = container.firstElementChild;
      if (rootEl instanceof HTMLElement) {
        reapplyStyle(rootEl, msg.style, shadowDoc.$media ?? {});
      }
      return;
    }
    if (msg.kind === "dragStart") {
      // Begin a drag session: retain the source kind + the gen it targets. dragMove/drop replies are
      // Tagged with this gen so the parent drops any that arrive after a re-render superseded it.
      dragSrc = msg.src;
      dragGen = msg.gen;
      sessionSeq = msg.dragSeq;
      return;
    }
    if (msg.kind === "dragEnd" || msg.kind === "dragCancel") {
      // The pointer left the canvas / the session was cancelled: forget the session so a late move
      // Or drop is a no-op, and clear any flow-3 (iframe-originated) drag state + auto-scroll.
      dragSrc = null;
      dragGen = -1;
      sessionSeq = -1;
      stopAutoScroll();
      return;
    }
    if (msg.kind === "dragMove") {
      // Display-only preview: hit-test the forwarded cursor, compute the placement, post dragOver.
      // Null target/instruction → post a null preview so the parent clears any stale indicator.
      const preview =
        dragSrc && shadowDoc
          ? previewAt(msg.cursor, dragSrc, shadowDoc, container.ownerDocument)
          : null;
      channel.post({ dragSeq: msg.dragSeq, gen: dragGen, kind: "dragOver", preview });
      // Arm/stop the self-sustaining auto-scroll for this cursor (an edge-hold keeps scrolling).
      updateAutoScroll(msg.cursor, msg.dragSeq);
      return;
    }
    if (msg.kind === "drop") {
      // Compute the drop FRESH from the live DOM (never from a cached preview) and post the result.
      const preview =
        dragSrc && shadowDoc
          ? previewAt(msg.cursor, dragSrc, shadowDoc, container.ownerDocument)
          : null;
      channel.post({
        dragSeq: msg.dragSeq,
        gen: dragGen,
        instruction: preview?.instruction ?? null,
        kind: "dropResult",
        targetPath: preview?.targetPath ?? null,
      });
      dragSrc = null;
      dragGen = -1;
      sessionSeq = -1;
      stopAutoScroll();
      return;
    }
    if (msg.kind === "assetVersions") {
      /* Replaced wholesale, like the keymap. The resolver the last render installed closed over the
         old map, and a patch draws through that resolver — so it is rebuilt around the new one
         here, not left for the next render. */
      assetVersions = msg.versions;
      assetRevisions = msg.revisions ?? {};
      const assets = versionedAssets(liveAssets);
      if (assets) {
        setCanvasAssetResolver((value) => resolveAssetRef(value, assets));
      }
      return;
    }
    if (msg.kind === "keymap") {
      // Replaced wholesale, never merged: the host sends the whole live table, so a chord the
      // Author unbound disappears here rather than lingering as a key the canvas still swallows.
      forwardTable = { chords: msg.chords, mac: msg.mac };
      return;
    }
    if (msg.kind === "setColorScheme") {
      // Document-level attribute flip — deliberately patch-free (no render, no gen).
      applyPreviewColorScheme(container.ownerDocument, msg.scheme);
      return;
    }
    if (msg.kind === "setBindingDisplay") {
      // The same kind of flip: every chip is already in the DOM with its name beside its value.
      applyBindingDisplay(container.ownerDocument, msg.display);
      return;
    }
    if (msg.kind === "setActiveRows") {
      /* `canvas.setActiveRow`, or this frame's own promotion coming back from the host: the whole
         map, so saying it twice changes nothing. A caret in a row that is about to stop being the
         active one is ended first, as a press in another row ends it. */
      const held = activeRowsRecord(rowView);
      const named = Object.entries(msg.rows);
      if (
        named.length === Object.keys(held).length &&
        named.every(([key, row]) => held[key] === row)
      ) {
        return;
      }
      if (isEditing()) {
        endEditForRows();
      }
      adoptActiveRows(rowView, msg.rows);
      if (renderCtx) {
        syncRows(container, renderCtx.rows);
        settleRows();
        postContentHeight();
      }
      return;
    }
    if (msg.kind === "setPopoverOpen") {
      popoverOpen = msg.path === null ? null : serializeJxPath(msg.path);
      applyCanvasPopoverOpen(container, popoverOpen);
      applyCanvasDialogOpen(container, dialogOpen);
      // The panel entering or leaving flow changes the content box, and the ResizeObserver only
      // Sees `#jx-canvas-root` — an absolutely positioned panel does not move it.
      postContentHeight();
      return;
    }
    if (msg.kind === "setDialogOpen") {
      dialogOpen = msg.path === null ? null : serializeJxPath(msg.path);
      applyCanvasDialogOpen(container, dialogOpen);
      postContentHeight();
      return;
    }
    if (msg.kind === "redefineElement") {
      /* The canvas half of embedding.md §7. The definition is replaced in THIS realm; instances
         already on the canvas keep the old one until the host's next render replaces them. */
      /* SAFETY: The host posts only the component definition a save just wrote
         (`redefineElementOnCanvases`), a whole `.json` element document, and `redefineElement`
         itself rejects one whose `tagName` is not a hyphenated literal. */
      void redefineElement(msg.doc as JxDocument, msg.base);
      return;
    }
    if (msg.kind === "setLocale") {
      /* The other document-level attribute flip, and the whole visible half of an axis-3 locale:
         `dir` is what makes an RTL preview actually mirror, and `lang` is what CSS's `:lang()` and
         the font stack select on. Patch-free like the scheme above — the TEXT is whatever file is
         open, because a translation in Jx is a different file rather than a different rendering. */
      applyPreviewLocale(
        container.ownerDocument,
        msg.locale === null ? null : { dir: msg.dir, locale: msg.locale },
        localeBaseline,
      );
      return;
    }
    if (msg.kind === "remoteResults") {
      // Answers another frame of the tab fetched; the entries waiting on them are written now.
      adoptRemoteResults(remote, msg.session, msg.results);
      return;
    }
    if (msg.kind === "siteStyleUpdate") {
      // Live design-token edit: swap the site-style sheet in place, no re-render.
      applySiteStyle(msg.siteStyle, msg.media);
      /* Kept as well, for a render still building: its commit writes the site style its own
         message carried, which is OLDER than this one. The sheet used to be written at receipt, so
         on the FIFO channel a later update always won; the commit hands the win back below. */
      newerSiteStyle = { media: msg.media, siteStyle: msg.siteStyle };
      return;
    }
    if (msg.kind !== "render" || msg.gen < latestGen) {
      return;
    }
    applyPreviewColorScheme(container.ownerDocument, msg.colorScheme ?? null);
    applyBindingDisplay(container.ownerDocument, msg.bindingDisplay ?? null);
    applyPreviewLocale(container.ownerDocument, msg.locale ?? null, localeBaseline);
    // A render replaces the DOM under a live edit session — COMMIT it first (never discard). The
    // Resulting editCommit/editEnd post synchronously here, so on the FIFO channel they precede
    // This render's renderComplete and the parent routes them by the host's not-yet-flipped tab
    // Identity — a commit racing a tab switch still lands in the document it belonged to.
    if (isEditing()) {
      releaseActiveEdit();
    }
    latestGen = msg.gen;
    // This render was posted after any update already seen, so its site style is at least as new.
    newerSiteStyle = null;
    liveAssets = msg.assets ?? null;
    // Adopt the document's caret vocabulary BEFORE rendering: which tags hold a caret depends on
    // The format class, and a `.md` page and a native `.json` component do not agree. Absent means
    // A document with no format, where the studio's own element metadata answers on its own.
    setEditableVerdicts(msg.editableTags ?? null);
    setInlineVocabulary(msg.inlineTags ?? null);
    // Before anything is drawn: a document in this render may be the first to name one of them.
    adoptScripts(msg.scripts);
    const { gen, mapperCtx } = msg;
    /* SAFETY: The host posts `shadowDoc` as a JSON round-trip of the tab's raw page document (or of
       the stylebook specimen), so it is a `JxMutableNode` in the forward-op coordinate space. */
    const rawDoc = msg.shadowDoc as JxMutableNode;
    void (async () => {
      try {
        const renderOpts: RenderDocumentOptions = {
          assets: versionedAssets(msg.assets ?? null),
          container,
          /* SAFETY: The host posts `doc` as a JSON round-trip of `resolveCanvasDocument`'s render
             document (or the stylebook specimen), which is the resolved `JxDocument` it renders. */
          doc: msg.doc as JxDocument,
          docBase: msg.docBase,
          mapperCtx: {
            canvasMode: mapperCtx.canvasMode,
            layoutWrapped: mapperCtx.layoutWrapped,
            pageContentOffset: mapperCtx.pageContentOffset,
            pageContentPrefix: mapperCtx.pageContentPrefix,
          },
          diffMarks: msg.diffMarks ?? null,
          mode: msg.mode,
          popoverOpen: msg.popoverOpen ? serializeJxPath(msg.popoverOpen) : null,
          dialogOpen: msg.dialogOpen ? serializeJxPath(msg.dialogOpen) : null,
          siteStyle: msg.siteStyle,
          workingLocale: msg.workingLocale ?? null,
        };
        /* Remote data, for an editable view the host sent some for (studio.md §4.5). Adopted
           before the scope is built, since building it is what asks. */
        const answers = isEditableMode(msg.mode) ? (msg.remote ?? null) : null;
        if (answers) {
          adoptRemote(remote, answers);
          renderOpts.remoteLookup = (lookup, run) => answerLookup(remote, lookup, run);
        }
        if (msg.projectFormulas) {
          renderOpts.projectFormulas = msg.projectFormulas;
        }
        if (msg.specimen) {
          renderOpts.specimen = msg.specimen;
        }
        renderOpts.rows = rowView;
        renderOpts.onRowsChanged = settleRows;
        /* Everything that takes time happens here, against a frame still showing the previous
           render whole: its DOM, its scopes and its rules. The frame used to release all three
           BEFORE this await, so every escalation showed the old page stripped of its styles for as
           long as the new one took to build (§4.1). A failure in here now leaves that picture, and
           the shadow doc and context patches are applied against, exactly as they were. */
        const commit = await prepareResolvedDocument(renderOpts);
        /* A superseded render swaps nothing in. It used to swap its tree in regardless and adopt
           only the bookkeeping conditionally, so a slow older render finishing after a newer one
           left a stale picture under the newer one's shadow doc, and overwrote `handle` with a
           scope nothing would ever stop. */
        if (gen !== latestGen) {
          return;
        }
        // The old DOM stayed live across the await, so a caret may have opened in it since.
        if (isEditing()) {
          releaseActiveEdit();
        }
        /* Release the previous render and draw the next one in ONE task, so no frame can be
           painted between them: its reactive scopes (the root, and any surgically rendered
           subtrees), then its stylesheets. Scope teardown releases each page element's rules on
           its own, but a component draws its internals in a scope nothing here stops, so the reset
           is what reclaims those; without it the shared sheet grew by a component's rules on every
           render. */
        disposeAllSubtrees();
        stopDataScopeWatch?.();
        stopDataScopeWatch = null;
        handle?.dispose();
        handle = null;
        resetDocumentStyles(container.ownerDocument);
        /* The rows this render is drawn with, adopted in the same step as the tree they describe:
           taken at receipt, they would have renamed nothing on the picture still standing while
           telling the next patch that they had. */
        adoptActiveRows(rowView, msg.activeRows);
        rowView.limit = normalizeRowLimit(msg.rowLimit);
        rowView.samples = msg.rowSamples ?? {};
        rowView.titles = msg.tagTitles ?? {};
        strandedEchoes.clear();
        handle = commit();
        // In the same step, so the older style the commit just wrote is never painted.
        reapplyNewerSiteStyle();
        /* A render replaces the DOM, so the open attribute goes with it. The host sends the value
           on the render message for exactly this reason; a frame that kept only its own copy
           would reopen the wrong panel after a tab switch. */
        popoverOpen = msg.popoverOpen ? serializeJxPath(msg.popoverOpen) : null;
        dialogOpen = msg.dialogOpen ? serializeJxPath(msg.dialogOpen) : null;
        applyCanvasPopoverOpen(container, popoverOpen);
        applyCanvasDialogOpen(container, dialogOpen);
        /* What each inline element holds besides its content, stamped where a commit of the block
           around it can read it back (`editor/kept-node.ts`). From the raw document, which still
           has the event handlers the drawn one was stripped of. */
        if (isEditableMode(msg.mode)) {
          stampKept(container, rawDoc, isEditableBlock);
        }
        // Adopt this generation's shadow doc + render context now that it is the live render.
        shadowDoc = rawDoc;
        renderCtx = handle.ctx;
        renderedGen = gen;
        currentMode = msg.mode;
        entryRoot = msg.entryRoot ?? null;
        reportsStatus = answers !== null;
        renderedState = renderOpts.doc.state;
        channel.post({ gen, kind: "renderComplete" });
        /* Where each binding stands, ahead of the scope below: the host reads "is anything still
           loading" off this when the scope arrives. A new render always reports, even unchanged. */
        lastStatus = "";
        reportStatus();
        armIdleWatch();
        // Thread a serializable snapshot of the resolved $defs to the parent so the data-explorer
        // Panel shows live data (the iframe, not the parent, now resolves the scope). Inside a
        // Reactive effect: dev-proxy data sources ($prototype/$src) return a ref that fills AFTER
        // BuildScope returns, and serializeDataScope reads defs[key], so the effect tracks those
        // Refs and RE-POSTS an updated snapshot when the data settles (the host gen-gates stale
        // Ones). Isolated in try/catch: a serialization failure never breaks the render ack above.
        const { defs } = handle.ctx;
        stopDataScopeWatch = observeScope(() => {
          try {
            channel.post({ gen, kind: "dataScope", scope: serializeDataScope(defs) });
          } catch {
            // A pathological scope can't be serialized — skip; the render itself succeeded.
          }
        });
        // Size the iframe to the freshly-rendered content (the ResizeObserver tracks later reflows).
        postContentHeight();
      } catch (error) {
        channel.post({ gen, kind: "renderError", message: failureText(error) });
      }
    })();
  });

  channel.post({ capabilities: FRAME_CAPABILITIES, kind: "ready" });
  return () => {
    off();
    // Leave the root as it booted, so a frame started after this one captures the same baseline.
    applyPreviewLocale(container.ownerDocument, null, localeBaseline);
    stopInteraction();
    stopKeyForwarding();
    stopPanKeyReport();
    panDoc.removeEventListener("pointerdown", onPanDown, true);
    panDoc.removeEventListener("auxclick", onPanAux, true);
    stopInlineEdit();
    stopSlashBridge();
    stopImageRetry();
    if (idleFrame && win) {
      win.cancelAnimationFrame(idleFrame);
    }
    idleFrame = 0;
    container.removeEventListener("error", onImageError, true);
    container.removeEventListener("load", onImageLoad, true);
    stopAutoScroll();
    heightObserver?.disconnect();
    container.removeEventListener("change", onStateInput, true);
    container.ownerDocument.removeEventListener("click", onLayoutClick, true);
    container.ownerDocument.removeEventListener("wheel", onWheel);
    container.ownerDocument.removeEventListener("dragenter", onNativeDragOver, true);
    container.ownerDocument.removeEventListener("dragleave", onNativeDragLeave, true);
    container.ownerDocument.removeEventListener("dragover", onNativeDragOver, true);
    container.ownerDocument.removeEventListener("drop", onNativeDrop, true);
    stopDataScopeWatch?.();
    if (statusTimer !== null) {
      clearTimeout(statusTimer);
    }
    handle?.dispose();
  };
}

/** The window surface {@link bootCanvasIframe} needs — injected so it's testable without a frame. */
interface BootWindow {
  location: { search: string };
  document: { querySelector: (selectors: string) => Element | null; body: HTMLElement };
  parent: {
    postMessage: (message: CanvasEnvelope<IframeToParent>, targetOrigin: string) => void;
  };
  addEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
}

/**
 * Boot the entry against a window: open a token+origin-authenticated channel to the parent (origin
 * and token are passed in via the iframe URL) and render into `#jx-canvas-root` (or `<body>`).
 */
export function bootCanvasIframe(win: BootWindow): () => void {
  const params = new URLSearchParams(win.location.search);
  // Authenticate the runtime dev-proxy resolve/server fetches to the token-gated loopback server.
  // The server rpcToken rides the iframe URL as `rpcToken`; the `token` param is the separate
  // PostMessage channel secret (set by the host). Absent on dev/chromium, where setResolveToken no-ops.
  setResolveToken(params.get("rpcToken"));
  // ParentOrigin authenticates the parent peer. The host (iframe-host.ts) passes it ONLY for an
  // Http(s) parent (dev / chromium — same-origin, the origin round-trips). It OMITS it for a
  // Non-http(s) parent (a custom scheme), whose custom scheme may not surface as a postMessage
  // Origin: a missing value here means fall back to "*" — token-gated, NOT a silent omission — and
  // Log it loudly so the looser origin check is visible.
  const explicitParentOrigin = params.get("parentOrigin");
  const parentOrigin = explicitParentOrigin || "*";
  if (!explicitParentOrigin) {
    console.warn(
      "[jx-canvas] no parentOrigin in iframe URL — accepting messages from any origin (token-gated). " +
        "The parent origin did not round-trip; the channel relies on the shared token alone.",
    );
  }
  // `canvas.html` draws `#jx-canvas-root` as a `<div>`; a page without it renders into `<body>`.
  const root = win.document.querySelector("#jx-canvas-root");
  const container = root instanceof HTMLElement ? root : win.document.body;
  const channel = postMessageChannel<IframeToParent, ParentToIframe>({
    acceptOrigin: parentOrigin,
    source: win,
    target: win.parent,
    targetOrigin: parentOrigin,
    token: params.get("token") || "",
  });
  return startCanvasIframe({ channel, container });
}

/**
 * Boot whichever frame the document's URL asks for. `canvas.html` is also the preview realm's
 * document (`preview-realm/frame.ts`, `project-state.md` §11.2): one page and one bundle serve
 * both, so every host that serves the canvas serves the realm with no route of its own.
 */
export function bootFrame(win: BootWindow & PreviewRealmWindow): () => void {
  return isPreviewRealmSearch(win.location.search) ? bootPreviewRealm(win) : bootCanvasIframe(win);
}

// Boot only when actually loaded as the iframe document (has a real parent frame), never in tests.
if (typeof window !== "undefined" && window.parent !== window) {
  bootFrame(window);
}
