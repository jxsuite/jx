import "./with-dom.js";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { setTransactGate, mutateUpdateProp, transactDoc } from "../src/tabs/transact";
import { isString } from "@jxsuite/schema/guards";
import type { JxMutableNode } from "@jxsuite/schema/types";
import {
  flush,
  installMockPlatform,
  registerPrimaryStage,
  resetStudioState,
  resetWorkspaceWithTab,
  stubRect,
} from "./harness";
import {
  activateTab,
  activeTab,
  PRIMARY_PANE,
  SECONDARY_PANE,
  workspace,
} from "../src/workspace/workspace";
import { effect, isReactive, reactive } from "../src/reactivity";
import { resetProjectShell, shell } from "../src/shell";
import { initShellRefs, setProjectState } from "../src/store";
import { activeCanvasSurface, surfaceForPane } from "../src/canvas/canvas-surface";
import { canvasPerf, resetCanvasPerf } from "../src/canvas/canvas-perf";
import { clearDragGhost, setDragGhost } from "../src/panels/drag-ghost";
import { isPanHeld, publishStageContext, setPanHeld } from "../src/canvas/stage-pan";
import type {
  DropPreview,
  FileDropHit,
  InsertZone,
  IframeToParent,
  ParentToIframe,
  RemoteResult,
} from "../src/canvas/iframe-protocol";
import type { JxDocOp } from "../src/tabs/patch-ops";
import type { IframeChannel, postMessageChannel } from "../src/canvas/iframe-channel";
import type { resolveCanvasDocument } from "../src/canvas/canvas-live-render";
import type { CanvasSlashRequest, CanvasTagClick, HostState } from "../src/canvas/iframe-host";
import type { CanvasPanel } from "../src/types";
import type { Tab, TabUi } from "../src/tabs/tab";
import { primarySelection } from "../src/tabs/selection";
import { setPatchConsumer } from "../src/tabs/patch-ops";
import { refreshRemoteData, remoteSession } from "../src/canvas/remote-data";
import { registerCanvasSurface } from "../src/canvas/surface-registry";

/* The panels of the FOCUSED pane's stage. Panels belong to a pane's surface now, not to the
   app (`src/canvas/canvas-surface.ts`); the array identity is stable, so a module-level
   binding still sees what the render mutated. */
const canvasPanels = activeCanvasSurface().panels;

/* SAFETY: `./with-dom.js` (imported first) calls happy-dom's `GlobalRegistrator.register()`, which
   installs the window's DetachedWindowAPI on `globalThis.happyDOM`; `setURL` is part of that API. */
const { happyDOM } = globalThis as typeof globalThis & {
  happyDOM: { setURL: (url: string) => void };
};
happyDOM.setURL("http://localhost:3000/");

// ─── Mocks: capture the channel and stub the parent-side resolver ───────────────

/** The options the host hands `postMessageChannel` for its parent-side canvas channel. */
type HostChannelOptions = Parameters<typeof postMessageChannel<ParentToIframe, IframeToParent>>[0];

interface FakeChannel {
  opts: HostChannelOptions;
  posts: ParentToIframe[];
  deliver: (message: IframeToParent) => void;
  /** Whether the host really disposed this channel — the only honest teardown signal there is. */
  disposed?: boolean;
}
const channels: FakeChannel[] = [];

void mock.module("../src/canvas/iframe-channel", () => ({
  postMessageChannel: (opts: HostChannelOptions): IframeChannel<ParentToIframe, IframeToParent> => {
    let handler: ((message: IframeToParent) => void) | null = null;
    const rec: FakeChannel = { deliver: (message) => handler?.(message), opts, posts: [] };
    channels.push(rec);
    return {
      dispose: () => {
        rec.disposed = true;
      },
      onMessage: (next) => {
        handler = next;
        return () => {};
      },
      post: (message) => {
        rec.posts.push(message);
        // Exercise the host's real target (iframe.contentWindow?.postMessage) for coverage; it's a
        // No-op against a detached happy-dom iframe. Enveloped as the real channel sends it.
        opts.target.postMessage({ "jx:canvas": opts.token, payload: message }, opts.targetOrigin);
      },
    };
  },
}));

/** A matcher for the posts of one message kind, narrowing the union to that member. */
function ofKind<K extends ParentToIframe["kind"]>(kind: K) {
  return (message: ParentToIframe): message is Extract<ParentToIframe, { kind: K }> =>
    message.kind === kind;
}

/** The posts of one kind a channel has received, in order. */
function postsOfKind<K extends ParentToIframe["kind"]>(
  channel: FakeChannel,
  kind: K,
): Extract<ParentToIframe, { kind: K }>[] {
  return channel.posts.filter(ofKind(kind));
}

/**
 * A stage panel carrying only the members these tests give it.
 *
 * @param fields - The panel's artboard canvas, plus its media name and ready flag when a test needs
 *   them.
 */
function stagePanel(fields: {
  canvas: HTMLElement;
  mediaName?: string | null;
  ready?: boolean;
}): CanvasPanel {
  /* SAFETY: Everything this file drives reads a stage panel through `canvas` (the
     canvas-surface lookup that maps an artboard to its pane), `mediaName` (hit → activeMedia,
     getActivePanel) and `ready` (canvas-patcher's every-panel-ready gate). `element`,
     `viewport`, `scrollContainer`, `_width` and `renderScope` belong to the DOM renderer in
     canvas-render.ts, which these tests never run. A missing or null `mediaName` is the
     "no breakpoint" panel the tests mean. */
  return fields as CanvasPanel;
}

/** The live host mounted on `canvasEl`; a test that asks for one has just mounted it. */
function hostOf(canvasEl: HTMLElement): HostState {
  const host = hostForCanvas(canvasEl);
  if (!host) {
    throw new Error("no canvas host is mounted on this element");
  }
  return host;
}

/** The element `selector` matches under `root`, failing the test when the host drew none. */
function partOf(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) {
    throw new TypeError(`no element matches ${selector}`);
  }
  return element;
}

/** A document's element children, failing loudly when the fixture holds anything else. */
function elementChildren(node: JxMutableNode | null): JxMutableNode[] {
  const children = node?.children;
  if (!Array.isArray(children)) {
    throw new TypeError("expected the document to hold an array of children");
  }
  return children.map((child) => {
    if (isString(child)) {
      throw new TypeError("expected an element child, found a text node");
    }
    return child;
  });
}

// The host now imports applyDropInstruction (panels/dnd → stylebook-panel); stub it light.
void mock.module("../src/panels/stylebook-panel", () => ({
  renderComponentPreview: async () => document.createElement("div"),
}));

/**
 * What the stubbed `resolveCanvasDocument` resolves with: the real result type, less the media
 * context (`assets`) that none of these renders set.
 */
type ResolvedFixture = Omit<Awaited<ReturnType<typeof resolveCanvasDocument>>, "assets">;

const DEFAULT_RESOLVED: ResolvedFixture = {
  docBase: "http://localhost:3000/doc.json",
  entryRoot: null,
  mapperCtx: {
    canvasMode: "design",
    layoutWrapped: false,
    pageContentOffset: null,
    pageContentPrefix: null,
  },
  renderDoc: { children: ["hi"], tagName: "div" },
  rowSamples: {},
  tagTitles: {},
  scripts: {},
  siteStyle: null,
  specimen: null,
  unresolvedSources: [],
};
let resolved: ResolvedFixture = structuredClone(DEFAULT_RESOLVED);
let resolveCalls = 0;
void mock.module("../src/canvas/canvas-live-render", () => ({
  resolveCanvasDocument: () => {
    resolveCalls += 1;
    return Promise.resolve(resolved);
  },
}));

const {
  adoptDragSession,
  beginDragSession,
  canvasIdleBlockers,
  clearDropIndicator,
  commitActiveEditSession,
  currentDragSession,
  endDragSession,
  getEditBarAnchorRect,
  pointerAnchor,
  getEditSnapshot,
  hostDragGeometry,
  hostForCanvas,
  INSERT_HIDE_DELAY,
  isCaretActive,
  liveDragHostAt,
  mountIframeCanvas,
  mountStylebookCanvas,
  panToStylebookTag,
  postApplyFormat,
  postActiveRowsToLiveHosts,
  postBindingDisplayToLiveHosts,
  postColorSchemeToLiveHosts,
  postLocaleToLiveHosts,
  postRedefineElementToLiveHosts,
  postDragMessage,
  postSiteStyleToLiveHosts,
  postEntryStateToHosts,
  postPatchToHosts,
  postStyleUpdateToStylebookHosts,
  releaseCanvasHosts,
  requestCanvasEval,
  requestTemplateEval,
  setCanvasContextMenuHandler,
  setCanvasPointerDownHandler,
  setCanvasTagClickHandler,
  setCanvasSlashHandler,
  setIframePatchEscalation,
  setFileDropHandler,
  shieldCanvasesForDrag,
  setInsertZoneClickHandler,
  setStylebookHitHandler,
  setToolbarRefresh,
} = await import("../src/canvas/iframe-host");
const { flushCanvasEdits } = await import("../src/canvas/iframe-host");
const { needsRefusalRedraw, needsReleaseReconcile, setEntryFieldWriter, setEntryImagePicker } =
  await import("../src/canvas/iframe-host");
const { commitEntryTextField } = await import("../src/content/entry-fields");

beforeEach(() => {
  channels.length = 0;
  document.body.innerHTML = "";
  resolved = structuredClone(DEFAULT_RESOLVED);
  resolveCalls = 0;
  resetProjectShell();
});

describe("mountIframeCanvas", () => {
  test("creates one authenticated iframe and posts the resolved doc on ready", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);

    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);

    const iframe = canvasEl.querySelector("iframe");
    expect(iframe).toBeTruthy();
    const src0 = iframe!.getAttribute("src")!;
    expect(src0.startsWith("/packages/studio/canvas.html?")).toBe(true);
    const q0 = new URL(src0, location.href).searchParams;
    expect(q0.get("parentOrigin")).toBe(location.origin);
    expect(q0.get("token")).toBeTruthy();
    expect(channels).toHaveLength(1);
    // Not ready yet → the render is queued, not posted.
    expect(channels[0]!.posts).toHaveLength(0);

    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts).toHaveLength(1);
    expect(channels[0]!.posts[0]).toMatchObject({ gen: 1, kind: "render", mode: "design" });
  });

  test("an editable render carries the tab's remote session, and Refresh starts another", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);

    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    channels[0]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    const first = channels[0]!.posts.find(ofKind("render"))!;
    // The one host of the tab is the one that fetches, and the session starts with no answers.
    expect(first.remote).toEqual({
      fetch: true,
      results: {},
      server: false,
      session: remoteSession(tab),
    });

    // An answer the frame reports is kept, and every later render of the tab carries it.
    const answer: RemoteResult = { ok: true, value: [1, 2] };
    channels[0]!.deliver({
      key: "request {}",
      kind: "remoteSettled",
      result: answer,
      session: first.remote!.session,
    });
    await mountIframeCanvas(2, { tagName: "div" }, canvasEl);
    const second = postsOfKind(channels[0]!, "render").at(-1)!;
    expect(second.remote!.session).toBe(first.remote!.session);
    expect(second.remote!.results).toEqual({ "request {}": answer });

    // Refresh is the verb that fetches again: a new session, holding nothing.
    refreshRemoteData(tab);
    await mountIframeCanvas(3, { tagName: "div" }, canvasEl);
    const third = postsOfKind(channels[0]!, "render").at(-1)!;
    expect(third.remote!.session).not.toBe(first.remote!.session);
    expect(third.remote!.results).toEqual({});
  });

  /*
   * The render fan-out (§18.2). A design canvas draws one artboard per breakpoint and every one of
   * them renders the SAME document; resolving it per artboard cost N layout merges, 2N
   * whole-document JSON round trips, and — on a dynamic route — N POSTs to `/__jx_resolve__`. A
   * render pass is one generation, so the generation is what says "these mounts are the same
   * render".
   */
  describe("render fan-out across the hosts of one pass", () => {
    /** Three artboards of one pass, mounted the way canvas-render mounts them. */
    async function mountPass(gen: number, doc: JxMutableNode, tabId: string | null = null) {
      const els: HTMLElement[] = [];
      for (let i = 0; i < 3; i++) {
        const el = document.createElement("div");
        document.body.append(el);
        els.push(el);
        await mountIframeCanvas(gen, doc, el, 360 + i * 360, tabId);
      }
      for (const channel of channels) {
        channel.deliver({ kind: "ready" });
      }
      return els;
    }

    test("resolves the document once and posts it to every host", async () => {
      resetCanvasPerf();
      const doc = { tagName: "div" };
      await mountPass(7, doc);

      expect(resolveCalls).toBe(1);
      expect(canvasPerf.renderPreparations).toBe(1);
      expect(canvasPerf.hostRenderPosts).toBe(3);
      // Every host got a real render at the pass's generation — the shared resolution is fanned
      // Out, not swallowed by the first artboard.
      expect(channels).toHaveLength(3);
      for (const channel of channels) {
        expect(channel.posts.filter((p) => p.kind === "render")).toHaveLength(1);
        expect(channel.posts.at(-1)).toMatchObject({ gen: 7, kind: "render", mode: "design" });
      }
      // `prepareRender` is what a profiling run reads: passes, not panels.
      expect(canvasPerf.timings.prepareRender?.count).toBe(1);
    });

    test("the next generation resolves again — a pass is never reused across renders", async () => {
      const doc = { tagName: "div" };
      await mountPass(1, doc);
      expect(resolveCalls).toBe(1);
      await mountPass(2, doc);
      expect(resolveCalls).toBe(2);
    });

    test("two documents under one generation (git-diff) each resolve", async () => {
      const before = { tagName: "section" };
      const after = { tagName: "article" };
      const el = document.createElement("div");
      const el2 = document.createElement("div");
      document.body.append(el, el2);
      await mountIframeCanvas(4, before, el, 800, null);
      await mountIframeCanvas(4, after, el2, 800, null);
      // Identity, not generation, is what distinguishes them — the diff stage renders two different
      // Documents side by side in one pass.
      expect(resolveCalls).toBe(2);
    });

    test("the same document mounted for a different tab resolves again", async () => {
      // `editableTags` is derived from the tab's source format, so a payload prepared for one tab
      // Must never be handed to another.
      const doc = { tagName: "div" };
      const el = document.createElement("div");
      const el2 = document.createElement("div");
      document.body.append(el, el2);
      await mountIframeCanvas(5, doc, el, null, "tab-a");
      await mountIframeCanvas(5, doc, el2, null, "tab-b");
      expect(resolveCalls).toBe(2);
    });

    test("one artboard of a pass fetches the tab's remote data, and the others wait", async () => {
      resetWorkspaceWithTab();
      /* Every artboard draws the same document, so each fetching for itself is one request per
         breakpoint. The first host asked is the one that fetches; the rest are told to wait for
         the answer the host passes on. */
      await mountPass(11, { tagName: "div" });
      const fetching = channels.map((channel) => channel.posts.findLast(ofKind("render"))!.remote);
      expect(fetching.map((remote) => remote?.fetch)).toEqual([true, false, false]);
      expect(new Set(fetching.map((remote) => remote?.session)).size).toBe(1);

      // And it stays the same artboard on the next pass, so nothing is fetched twice.
      for (const [i, el] of [...document.body.children].entries()) {
        if (el instanceof HTMLElement && i < 3) {
          await mountIframeCanvas(12, { tagName: "div" }, el, 360 + i * 360, null);
        }
      }
      expect(
        channels.map((channel) => channel.posts.findLast(ofKind("render"))!.remote?.fetch),
      ).toEqual([true, false, false]);
    });

    test("an answer one artboard reports is passed on to the others, and only to them", async () => {
      resetWorkspaceWithTab();
      await mountPass(13, { tagName: "div" });
      for (const channel of channels) {
        channel.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      }
      const { session } = channels[0]!.posts.findLast(ofKind("render"))!.remote!;
      const result: RemoteResult = { ok: true, value: "answered" };
      channels[0]!.deliver({ key: "request k", kind: "remoteSettled", result, session });
      expect(postsOfKind(channels[0]!, "remoteResults")).toHaveLength(0);
      for (const waiting of channels.slice(1)) {
        expect(postsOfKind(waiting, "remoteResults")).toEqual([
          { kind: "remoteResults", results: { "request k": result }, session },
        ]);
      }
      // A second answer to the same lookup, and one for a session that is over, go nowhere.
      channels[1]!.deliver({ key: "request k", kind: "remoteSettled", result, session });
      channels[0]!.deliver({ key: "request z", kind: "remoteSettled", result, session: "gone:0" });
      expect(postsOfKind(channels[0]!, "remoteResults")).toHaveLength(0);
      expect(postsOfKind(channels[2]!, "remoteResults")).toHaveLength(1);
    });

    test("an artboard that finishes booting after an answer arrived is sent it with its render", async () => {
      resetWorkspaceWithTab();
      // Three artboards mounted while every frame is still loading: each render is queued.
      for (let i = 0; i < 3; i++) {
        const el = document.createElement("div");
        document.body.append(el);
        await mountIframeCanvas(14, { tagName: "div" }, el, 360 + i * 360, null);
      }
      channels[0]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      const first = channels[0]!.posts.findLast(ofKind("render"))!.remote!;
      expect(first.fetch).toBe(true);
      // The first frame's lookup answers before its siblings have booted.
      const result: RemoteResult = { ok: true, value: "answered" };
      channels[0]!.deliver({
        key: "request k",
        kind: "remoteSettled",
        result,
        session: first.session,
      });
      channels[2]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      // A frame that is not the fetcher waits with no timeout, so the answer has to be in its render.
      expect(channels[2]!.posts.findLast(ofKind("render"))!.remote).toEqual({
        fetch: false,
        results: { "request k": result },
        server: false,
        session: first.session,
      });
    });

    test("the artboard that fetches is the first whose frame is up, not the first mounted", async () => {
      resetWorkspaceWithTab();
      for (let i = 0; i < 3; i++) {
        const el = document.createElement("div");
        document.body.append(el);
        await mountIframeCanvas(15, { tagName: "div" }, el, 360 + i * 360, null);
      }
      // A frame still loading can fetch nothing, so naming it would leave the others waiting on it.
      channels[1]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      channels[0]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      expect(
        channels
          .slice(0, 2)
          .map((channel) => channel.posts.findLast(ofKind("render"))!.remote?.fetch),
      ).toEqual([false, true]);
    });

    test("the fetcher's role passes on when its artboard is removed", async () => {
      resetWorkspaceWithTab();
      const els = await mountPass(16, { tagName: "div" });
      expect(
        channels.map((channel) => channel.posts.findLast(ofKind("render"))!.remote?.fetch),
      ).toEqual([true, false, false]);
      // The breakpoint whose artboard fetched is deleted; the two that are left are drawn again.
      els[0]!.remove();
      await mountIframeCanvas(17, { tagName: "div" }, els[1]!, 720, null);
      await mountIframeCanvas(17, { tagName: "div" }, els[2]!, 1080, null);
      expect(
        channels.slice(1).map((channel) => channel.posts.findLast(ofKind("render"))!.remote?.fetch),
      ).toEqual([true, false]);
    });

    test("a frame that did not announce the capability is passed no answer", async () => {
      resetWorkspaceWithTab();
      await mountPass(18, { tagName: "div" });
      // The pass said `ready` with no capability list, as a frame bundle that predates it does.
      channels[1]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      const { session } = channels[0]!.posts.findLast(ofKind("render"))!.remote!;
      const result: RemoteResult = { ok: true, value: 1 };
      channels[0]!.deliver({ key: "request k", kind: "remoteSettled", result, session });
      expect(postsOfKind(channels[1]!, "remoteResults")).toHaveLength(1);
      expect(postsOfKind(channels[2]!, "remoteResults")).toHaveLength(0);
    });

    test("a colour-scheme flip between artboards is not baked into the shared payload", async () => {
      resetWorkspaceWithTab();
      const doc = { tagName: "div" };
      const first = document.createElement("div");
      const second = document.createElement("div");
      document.body.append(first, second);
      await mountIframeCanvas(9, doc, first, null, null);
      activeTab.value!.session.ui.previewColorScheme = "dark";
      await mountIframeCanvas(9, doc, second, null, null);
      for (const channel of channels) {
        channel.deliver({ kind: "ready" });
      }
      // One resolution, but the scheme is read per post.
      expect(resolveCalls).toBe(1);
      expect(channels[0]!.posts.at(-1)).toMatchObject({ colorScheme: null });
      expect(channels[1]!.posts.at(-1)).toMatchObject({ colorScheme: "dark" });
    });
  });

  test("the render message carries the active tab's forced preview scheme (auto → null)", async () => {
    resetWorkspaceWithTab();
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts[0]).toMatchObject({ colorScheme: null, kind: "render" });

    activeTab.value!.session.ui.previewColorScheme = "dark";
    await mountIframeCanvas(2, { tagName: "div" }, canvasEl);
    expect(channels[0]!.posts[1]).toMatchObject({ colorScheme: "dark", kind: "render" });
  });

  test("the render message carries the tab's binding display, so a frame booted later draws it", async () => {
    resetWorkspaceWithTab();
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts[0]).toMatchObject({ bindingDisplay: "values", kind: "render" });

    activeTab.value!.session.ui.bindingDisplay = "names";
    await mountIframeCanvas(2, { tagName: "div" }, canvasEl);
    expect(channels[0]!.posts[1]).toMatchObject({ bindingDisplay: "names", kind: "render" });
  });

  // A frame that boots after the pane's locale was posted must still draw the file's language.
  test("the render message carries the language the tab is drawn in", async () => {
    resetWorkspaceWithTab();
    setProjectState({
      dirs: new Map(),
      expanded: new Set(),
      isSiteProject: true,
      name: "site",
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "ar"] }, name: "site" },
      projectRoot: "",
      searchQuery: "",
      selectedPath: null,
    });
    try {
      activeTab.value!.documentPath = "pages/ar/about.json";
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      channels[0]!.deliver({ kind: "ready" });
      expect(channels[0]!.posts[0]).toMatchObject({
        kind: "render",
        locale: { dir: "rtl", locale: "ar" },
      });
    } finally {
      setProjectState(null);
    }
  });

  /* The frame's own class resolves carry the working language (studio.md §20.6), so the render
     that a change of it causes is the one that tells the frame. */
  test("the render message carries the working language, and null under All languages", async () => {
    resetWorkspaceWithTab();
    setProjectState({
      dirs: new Map(),
      expanded: new Set(),
      isSiteProject: true,
      name: "site",
      projectConfig: { i18n: { defaultLocale: "en", locales: ["en", "es"] }, name: "site" },
      projectRoot: "",
      searchQuery: "",
      selectedPath: null,
    });
    const { setWorkingLanguage } = await import("../src/i18n/working-language");
    try {
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      setWorkingLanguage("es");
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      channels[0]!.deliver({ kind: "ready" });
      expect(channels[0]!.posts[0]).toMatchObject({ kind: "render", workingLocale: "es" });

      setWorkingLanguage("");
      await mountIframeCanvas(2, { tagName: "div" }, canvasEl);
      expect(channels[0]!.posts.at(-1)).toMatchObject({ kind: "render", workingLocale: null });
    } finally {
      setWorkingLanguage("");
      setProjectState(null);
    }
  });

  /*
   * The scheme a render posts belongs to the tab being RENDERED, not to the tab with the keyboard.
   *
   * `session.ui.previewColorScheme` is a per-TAB choice, and this is verbatim the defect
   * `postColorSchemeToLiveHosts` was given a `root` for — the PUSH path was scoped to one stage and
   * the RENDER path was not. Worse than the push, because the per-pane effect in `studio.ts` only
   * re-runs when the scheme CHANGES: nothing repaired the side pane afterwards, so every later
   * re-render silently reverted it while its own Auto/Light/Dark control went on saying otherwise.
   */
  describe("the colour scheme a render posts is the RENDERED tab's", () => {
    /** A side tab with its own scheme, and a focused tab with a different one. */
    async function twoSchemes(
      side: TabUi["previewColorScheme"],
      focused: TabUi["previewColorScheme"],
    ) {
      resetWorkspaceWithTab();
      const { openTab } = await import("../src/workspace/workspace");
      const focusedTab = activeTab.value!;
      const sideTab = openTab({ document: { tagName: "div" }, id: "tab-scheme-side" });
      activateTab(focusedTab.id);
      focusedTab.session.ui.previewColorScheme = focused;
      sideTab.session.ui.previewColorScheme = side;
      return { focusedTab, sideTab };
    }

    test("a page mount posts its own tab's scheme, not the focused tab's", async () => {
      const { sideTab } = await twoSchemes("dark", "auto");
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      // The VIEW tab, exactly as `canvas-render.ts` passes it.
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl, null, sideTab.id, sideTab);
      channels.at(-1)!.deliver({ kind: "ready" });
      const posted = channels.at(-1)!.posts.at(-1);
      console.log(
        `[iframe-host] side=dark focused=auto → side render posts colorScheme=` +
          `${JSON.stringify(posted?.kind === "render" ? posted.colorScheme : undefined)}`,
      );
      expect(posted).toMatchObject({ colorScheme: "dark", kind: "render" });
    });

    test("and posts null for its own Auto tab while the focused tab is forced dark", async () => {
      const { sideTab } = await twoSchemes("auto", "dark");
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(2, { tagName: "div" }, canvasEl, null, sideTab.id, sideTab);
      channels.at(-1)!.deliver({ kind: "ready" });
      expect(channels.at(-1)!.posts.at(-1)).toMatchObject({ colorScheme: null, kind: "render" });
    });

    test("a stylebook mount resolves its tab from the stage it is mounted into", async () => {
      const { sideTab } = await twoSchemes("light", "dark");
      // `mountStylebookCanvas` takes no tab — the specimen has no tab identity — so the route is
      // The STAGE: `tabOfContainer(canvasEl)` → `paneOfContainer` → `stageContaining`.
      const { focusPane, splitRight } = await import("../src/workspace/workspace");
      activateTab(sideTab.id);
      expect(splitRight()?.id).toBe(SECONDARY_PANE);
      focusPane(PRIMARY_PANE);
      const wrap = document.createElement("div");
      document.body.append(wrap);
      const sideSurface = surfaceForPane(SECONDARY_PANE);
      // Put back whatever the side surface held, so no later test inherits this stage.
      const previousWrap = sideSurface.wrap;
      sideSurface.wrap = wrap;
      const canvasEl = document.createElement("div");
      wrap.append(canvasEl);

      mountStylebookCanvas(
        3,
        { doc: { tagName: "div" }, pathToTag: new Map(), tagToCardPath: new Map() },
        canvasEl,
        null,
      );
      channels.at(-1)!.deliver({ kind: "ready" });
      expect(channels.at(-1)!.posts.at(-1)).toMatchObject({ colorScheme: "light", kind: "render" });
      sideSurface.wrap = previousWrap;
    });
  });

  test("postSiteStyleToLiveHosts pushes the project style to ready page hosts", async () => {
    resetStudioState({
      projectConfig: {
        $media: { "--dark": "(prefers-color-scheme: dark)" },
        style: { "--brand": "#0f0" },
      },
    });
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });

    postSiteStyleToLiveHosts();
    expect(channels[0]!.posts.at(-1)).toEqual({
      kind: "siteStyleUpdate",
      media: { "--dark": "(prefers-color-scheme: dark)" },
      siteStyle: { "--brand": "#0f0" },
    });
  });

  test("postColorSchemeToLiveHosts posts setColorScheme to ready hosts only", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);

    // Not ready yet — nothing posts.
    postColorSchemeToLiveHosts("dark");
    expect(channels[0]!.posts).toHaveLength(0);

    channels[0]!.deliver({ kind: "ready" });
    postColorSchemeToLiveHosts("dark");
    expect(channels[0]!.posts.at(-1)).toEqual({ kind: "setColorScheme", scheme: "dark" });

    postColorSchemeToLiveHosts(null);
    expect(channels[0]!.posts.at(-1)).toEqual({ kind: "setColorScheme", scheme: null });
  });

  test("postBindingDisplayToLiveHosts posts only to a ready frame that announced the capability", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    const [channel] = channels;

    postBindingDisplayToLiveHosts("names");
    expect(channel!.posts).toHaveLength(0);

    // An older frame build: ready, but it never heard of the message and would drop it silently.
    channel!.deliver({ kind: "ready" });
    const before = channel!.posts.length;
    postBindingDisplayToLiveHosts("names");
    expect(channel!.posts).toHaveLength(before);

    // The frame rebooted as a build that names the capability.
    channel!.deliver({ capabilities: ["bindingDisplay"], kind: "ready" });
    postBindingDisplayToLiveHosts("names");
    expect(channel!.posts.at(-1)).toEqual({ display: "names", kind: "setBindingDisplay" });
    postBindingDisplayToLiveHosts("values");
    expect(channel!.posts.at(-1)).toEqual({ display: "values", kind: "setBindingDisplay" });

    // Scoped to one stage when the caller names one, and a stage that is gone is forgotten.
    const elsewhere = document.createElement("div");
    const count = channel!.posts.length;
    postBindingDisplayToLiveHosts("names", elsewhere);
    expect(channel!.posts).toHaveLength(count);
    postBindingDisplayToLiveHosts("names", canvasEl);
    expect(channel!.posts).toHaveLength(count + 1);
    canvasEl.remove();
    postBindingDisplayToLiveHosts("values");
    expect(channel!.posts).toHaveLength(count + 1);
  });

  /*
   * The direction rides with the tag rather than being derived in the frame: the frame would have
   * to carry the script table to work it out, and the answer is already known on this side.
   */
  test("postLocaleToLiveHosts carries the direction with the tag, to ready hosts only", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);

    postLocaleToLiveHosts("ar");
    expect(channels[0]!.posts).toHaveLength(0);

    channels[0]!.deliver({ kind: "ready" });
    postLocaleToLiveHosts("ar");
    expect(channels[0]!.posts.at(-1)).toEqual({ dir: "rtl", kind: "setLocale", locale: "ar" });

    postLocaleToLiveHosts(null);
    expect(channels[0]!.posts.at(-1)).toEqual({ dir: "ltr", kind: "setLocale", locale: null });

    /* Scoped, for the reason the scheme post is: the side pane's control must not re-language the
       primary pane's document. */
    const elsewhere = document.createElement("div");
    document.body.append(elsewhere);
    const before = channels[0]!.posts.length;
    postLocaleToLiveHosts("fr", elsewhere);
    expect(channels[0]!.posts).toHaveLength(before);
  });

  // A restored session writes the language after its files opened: the render a booting frame is
  // Waiting for must carry it, since no render follows.
  test("a language set while the host boots reaches the render it is waiting for", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);

    postLocaleToLiveHosts("ar", canvasEl);
    channels[0]!.deliver({ kind: "ready" });

    const posted = channels[0]!.posts.filter((m) => m.kind === "render" || m.kind === "setLocale");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "render", locale: { dir: "rtl", locale: "ar" } });
  });

  /*
   * A definition is a fact about the realm, so the post is unscoped; and it crosses postMessage,
   * so a reactive record is cloned to plain data first.
   */
  test("postRedefineElementToLiveHosts tells every ready host, as plain data, and counts them", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    const doc = reactive({ tagName: "jx-probe", children: [{ tagName: "b" }] });

    expect(postRedefineElementToLiveHosts(doc, "http://x/components/jx-probe.json")).toBe(0);
    expect(channels[0]!.posts).toHaveLength(0);

    channels[0]!.deliver({ kind: "ready" });
    expect(postRedefineElementToLiveHosts(doc, "http://x/components/jx-probe.json")).toBe(1);
    expect(channels[0]!.posts.at(-1)?.kind).toBe("redefineElement");
    const last = channels[0]!.posts.findLast(ofKind("redefineElement"))!;
    expect(last.base).toBe("http://x/components/jx-probe.json");
    expect(last.doc).toEqual({ children: [{ tagName: "b" }], tagName: "jx-probe" });
    expect(last.doc).not.toBe(doc);
  });

  test("uses the platform's canvasUrl when set, default otherwise", async () => {
    const saved = globalThis.__jxPlatform;
    // With a platform that sets canvasUrl, the iframe boots from that URL.
    installMockPlatform({ canvasUrl: "/__studio__/canvas.html" });
    try {
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      const iframe = canvasEl.querySelector("iframe")!;
      const src1 = iframe.getAttribute("src")!;
      expect(src1.startsWith("/__studio__/canvas.html?")).toBe(true);
      const q1 = new URL(src1, location.href).searchParams;
      expect(q1.get("parentOrigin")).toBe(location.origin);
      expect(q1.get("token")).toBeTruthy();
    } finally {
      globalThis.__jxPlatform = saved;
    }
  });

  /* The fallback, which for most of its life was a literal `/packages/studio/canvas.html` — the
     repo dev server's path, baked into a browser bundle, correct on one host out of four. It
     resolves against the ENTRY's directory now, so it is right everywhere rather than accidentally
     unused because every other host overrode it. tests/with-dom.ts anchors the entry at the url the
     dev server really serves it from, so the answer here is byte-identical to the old literal. */
  test("with no canvasUrl the default resolves beside the bundle", async () => {
    const saved = globalThis.__jxPlatform;
    installMockPlatform({ id: "devserver" });
    try {
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(41, { tagName: "div" }, canvasEl);
      const src = canvasEl.querySelector("iframe")!.getAttribute("src")!;
      expect(src.startsWith("/packages/studio/canvas.html?")).toBe(true);
    } finally {
      globalThis.__jxPlatform = saved;
    }
  });

  test("a relative canvasUrl keeps the iframe same-origin (channel origin === location.origin)", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);

    const iframe = canvasEl.querySelector("iframe")!;
    const src = iframe.getAttribute("src")!;
    // The src attribute stays RELATIVE (path-only, no scheme://host) — byte-identical same-origin.
    expect(src.startsWith("/packages/studio/canvas.html?")).toBe(true);
    const u = new URL(src, location.href);
    expect(u.searchParams.get("parentOrigin")).toBe(location.origin);
    expect(u.searchParams.get("token")).toBeTruthy();
    // IframeOrigin === location.origin → the channel accepts/targets the parent's own origin.
    expect(channels[0]!.opts.acceptOrigin).toBe(location.origin);
    expect(channels[0]!.opts.targetOrigin).toBe(location.origin);
  });

  test("a cross-origin canvasUrl carrying ?win=7 preserves win and appends parentOrigin+token", async () => {
    const saved = globalThis.__jxPlatform;
    installMockPlatform({
      canvasUrl: "http://127.0.0.1:54321/__studio__/canvas.html?win=7",
    });
    try {
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      const iframe = canvasEl.querySelector("iframe")!;
      const src = iframe.getAttribute("src")!;
      // Absolute loopback origin is emitted verbatim (cross-origin), with all three query params.
      const u = new URL(src);
      expect(u.origin).toBe("http://127.0.0.1:54321");
      expect(u.searchParams.get("win")).toBe("7");
      expect(u.searchParams.get("parentOrigin")).toBe(location.origin);
      expect(u.searchParams.get("token")).toBeTruthy();
      // Channel accepts/targets the loopback origin, NOT the parent's own origin.
      expect(channels[0]!.opts.acceptOrigin).toBe("http://127.0.0.1:54321");
      expect(channels[0]!.opts.targetOrigin).toBe("http://127.0.0.1:54321");
    } finally {
      globalThis.__jxPlatform = saved;
    }
  });

  test("an http(s) parent passes parentOrigin (strict, same-origin) — the channel stays gateable", async () => {
    // The default happy-dom parent is http://localhost:3000 → parentOrigin round-trips and is passed.
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    const src = canvasEl.querySelector("iframe")!.getAttribute("src")!;
    const u = new URL(src, location.href);
    expect(u.searchParams.get("parentOrigin")).toBe(location.origin);
  });

  test("a NON-http(s) parent (views://) OMITS parentOrigin so the iframe falls to '*'+token", async () => {
    // Simulate a custom-scheme shell: the parent doc is on a custom scheme (views://) whose origin may
    // Not surface as a postMessage event.origin. The host must OMIT parentOrigin so the iframe falls
    // Back to acceptOrigin '*' + the shared token rather than silently stalling. The parent side here
    // Stays STRICT — it accepts/targets the real loopback iframeOrigin (asserted below).
    const saved = globalThis.__jxPlatform;
    installMockPlatform({ canvasUrl: "http://127.0.0.1:54321/__studio__/canvas.html" });
    const realLocation = globalThis.location;
    // Override location with a views:// (non-http) parent for this test only.
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: { href: "views://studio/index.html", origin: "views://studio", protocol: "views:" },
    });
    try {
      const canvasEl = document.createElement("div");
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      const src = canvasEl.querySelector("iframe")!.getAttribute("src")!;
      const u = new URL(src);
      // ParentOrigin is OMITTED (the iframe-entry side then falls back to '*'); token still present.
      expect(u.searchParams.has("parentOrigin")).toBe(false);
      expect(u.searchParams.get("token")).toBeTruthy();
      // The PARENT channel stays STRICT: it accepts/targets the real loopback origin, not views://.
      expect(channels[0]!.opts.acceptOrigin).toBe("http://127.0.0.1:54321");
      expect(channels[0]!.opts.targetOrigin).toBe("http://127.0.0.1:54321");
    } finally {
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: realLocation,
      });
      globalThis.__jxPlatform = saved;
    }
  });

  test("JSON round-trips the doc so non-cloneable values (functions) are dropped", async () => {
    const renderDoc: JxMutableNode = { children: ["hi"], tagName: "div" };
    /* A function is not a JSON value, so the node's type cannot hold one: define it past the type,
       as an ordinary enumerable key, so the post's JSON round trip has something to drop. */
    Object.defineProperty(renderDoc, "onClick", {
      configurable: true,
      enumerable: true,
      value: () => {},
      writable: true,
    });
    resolved = { ...DEFAULT_RESOLVED, renderDoc };
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, {}, canvasEl);
    channels[0]!.deliver({ kind: "ready" });

    const posted = channels[0]!.posts.find(ofKind("render"))!;
    // Exact equality: `onClick` is gone, and nothing else changed on the way through.
    expect(posted.doc).toEqual({ children: ["hi"], tagName: "div" });
  });

  test("posts the raw page doc as the iframe's shadow doc (patch source-of-truth)", async () => {
    const canvasEl = document.createElement("div");
    // The raw doc differs from the resolved render doc — it's what forward ops are recorded against.
    await mountIframeCanvas(1, { children: ["raw"], tagName: "section" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });

    const posted = channels[0]!.posts.find(ofKind("render"))!;
    expect(posted.shadowDoc).toEqual({ children: ["raw"], tagName: "section" });
    // It's a clone, not the resolved render doc (which the live-render mock returns as DEFAULT_RESOLVED).
    expect(posted.doc).toEqual(DEFAULT_RESOLVED.renderDoc);
  });

  test("a document's script crosses as text beside it, and in neither document (`spec.md` §23.2)", async () => {
    const { closeAllTabs, openTab } = await import("../src/workspace/workspace");
    const specifier = "jx-script:http://localhost:3000/pages/home.json#client";
    const raw: JxMutableNode = {
      children: [
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "export const greet = () => 'hi';",
        },
      ],
      state: { greet: { $export: "greet", $prototype: "Function", $src: "#client" } },
      tagName: "section",
    };
    const viewTab = openTab({ document: raw, documentPath: "pages/home.json", id: "scripted" });
    resolved = {
      ...DEFAULT_RESOLVED,
      scripts: { [specifier]: "export const greet = () => 'hi';" },
    };
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, raw, canvasEl, null, viewTab.id, viewTab);
    channels[0]!.deliver({ kind: "ready" });

    const posted = channels[0]!.posts.find(ofKind("render"))!;
    expect(posted.scripts).toEqual({ [specifier]: "export const greet = () => 'hi';" });
    // The shadow doc is the edited document, addressed the way the drawn one is.
    expect(posted.shadowDoc).toEqual({
      // The module script keeps its place, its text emptied: the text crosses beside it.
      children: [{ attributes: { type: "module" }, tagName: "script", textContent: "" }],
      state: { greet: { $export: "greet", $prototype: "Function", $src: specifier } },
      tagName: "section",
    });
    closeAllTabs();
  });

  test("the project's formulas cross with the render, for the components it draws (spec.md §13.4)", async () => {
    const double = {
      $expression: { operator: "*", target: { $ref: "$args/n" }, value: 2 },
      parameters: ["n"],
    };
    resolved = { ...DEFAULT_RESOLVED, projectFormulas: { double } };
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, { tagName: "section" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts.find(ofKind("render"))!.projectFormulas).toEqual({ double });
  });

  test("a project with no formulas sends none", async () => {
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, { tagName: "section" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts.find(ofKind("render"))).not.toHaveProperty("projectFormulas");
  });

  test("a render composed of no scripted document carries no `scripts` at all", async () => {
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, { tagName: "section" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    expect(channels[0]!.posts.find(ofKind("render"))).not.toHaveProperty("scripts");
  });

  test("reuses a single iframe + channel across re-renders of the same canvas", async () => {
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, {}, canvasEl);
    await mountIframeCanvas(2, {}, canvasEl);
    expect(canvasEl.querySelectorAll("iframe")).toHaveLength(1);
    expect(channels).toHaveLength(1);
  });

  test("sets the iframe width to the breakpoint widthPx, and 100% when null", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);

    // A breakpoint panel passes its explicit width → the iframe's layout viewport is that wide, so
    // The real @media inside the iframe evaluates against the breakpoint width.
    await mountIframeCanvas(1, {}, canvasEl, 768);
    const iframe = canvasEl.querySelector("iframe")!;
    expect(iframe.style.width).toBe("768px");
    // The rest of cssText is untouched (fixed-height viewport; content scrolls inside).
    expect(iframe.style.minHeight).toBe("480px");
    expect(iframe.className).toBe("jx-canvas-iframe");

    // A full-width / edit-mode / git-diff panel (null width) falls back to 100%, reusing the iframe.
    await mountIframeCanvas(2, {}, canvasEl, null);
    expect(canvasEl.querySelectorAll("iframe")).toHaveLength(1);
    expect(iframe.style.width).toBe("100%");
  });

  test("posts immediately (no queue) once the iframe is ready", async () => {
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, {}, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    channels[0]!.posts.length = 0;

    await mountIframeCanvas(7, {}, canvasEl);
    expect(channels[0]!.posts).toHaveLength(1);
    expect(channels[0]!.posts[0]).toMatchObject({ gen: 7 });
  });

  test("non-ready messages are ignored for the render queue", async () => {
    const canvasEl = document.createElement("div");
    await mountIframeCanvas(1, {}, canvasEl);
    channels[0]!.deliver({ kind: "renderComplete", gen: 1 });
    expect(channels[0]!.posts.some((p) => p.kind === "render")).toBe(false);
  });
});

// ─── Interaction: selection + overlays from posted geometry (Phase 2) ───────────

async function mountReady(): Promise<HTMLElement> {
  const canvasEl = document.createElement("div");
  // Inside the pane's stage, which is where an artboard really lives — the forwarded wheel is
  // Replayed on the stage that CONTAINS the frame. `beforeEach` empties the body, so the stage is
  // Re-attached here rather than assumed.
  // A FRESH stage per mount. The surface record outlives `beforeEach`'s `innerHTML = ""`, so
  // Reusing the last one would leave every previous test's artboard still inside it.
  const stage = document.createElement("div");
  stage.className = "pane-stage";
  stage.dataset.jxRegion = "pane.primary";
  document.body.append(stage);
  registerCanvasSurface(PRIMARY_PANE, stage);
  stage.append(canvasEl);
  // Mount for the active tab (when one exists) and ack the render so the host adopts the tab
  // Identity — doc-mutating bridge messages (editCommit/editSplit/editInsert/dropResult) route by
  // The host's tabId, never by activeTab at message time.
  await mountIframeCanvas(1, {}, canvasEl, null, activeTab.value?.id ?? null);
  channels[0]!.deliver({ kind: "ready" });
  channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
  return canvasEl;
}

describe("iframe canvas interaction", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("a hit selects the node and draws the selection box from the posted rect", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } },
      kind: "hit",
    });

    expect(activeTab.value?.session.selection).toEqual([["children", 0]]);
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");
    expect(sel.style.left).toBe("10px");
    expect(sel.style.top).toBe("5px");
    expect(sel.style.width).toBe("100px");
    expect(sel.style.height).toBe("20px");
  });

  test("caretDismissed makes the caret's block the selection when it had moved elsewhere", async () => {
    await mountReady();
    const hit = (path: (string | number)[]) => ({
      hit: { path, rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit" as const,
    });
    channels[0]!.deliver(hit(["children", 0]));
    channels[0]!.deliver({ kind: "caretDismissed", path: ["children", 1] });
    expect(activeTab.value?.session.selection).toEqual([["children", 1]]);
  });

  test("caretDismissed keeps a selection that already holds the block", async () => {
    await mountReady();
    const tab = activeTab.value!;
    tab.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    channels[0]!.deliver({ kind: "caretDismissed", path: ["children", 1] });
    expect(tab.session.selection).toEqual([
      ["children", 0],
      ["children", 1],
    ]);
  });

  /*
   * The parent's only proof that the author is back on the canvas — `studio.ts` injects the block
   * action bar's suppression release here. {@link focusHostPane} cannot serve: `focusPane` returns
   * early when the pane already has focus, which is the ordinary case AND the one the release
   * exists for (clicking the element that is already selected posts the same path back, so the
   * parent's render path has nothing to compare).
   */
  test("both canvas pointerdown messages report to the injected handler", async () => {
    await mountReady();
    let fired = 0;
    setCanvasPointerDownHandler(() => {
      fired += 1;
    });
    try {
      channels[0]!.deliver({ kind: "paneFocus" });
      expect(fired).toBe(1);
      // `hit` reports too, for the same reason it also calls `focusHostPane`: the canvas bundle
      // Ships prebuilt, so a frame whose build predates `paneFocus` still has to be heard.
      channels[0]!.deliver({
        hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
        kind: "hit",
      });
      expect(fired).toBe(2);
    } finally {
      setCanvasPointerDownHandler(null);
    }
    // Unregistered, the messages are still handled — they just report to nobody.
    channels[0]!.deliver({ kind: "paneFocus" });
    expect(fired).toBe(2);
  });

  test("a ctrl/cmd-click ACCUMULATES instead of replacing (studio-ui-guidelines.md §8.1)", async () => {
    await mountReady();
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } },
      kind: "hit",
    });
    channels[0]!.deliver({
      additive: true,
      hit: { path: ["children", 1], rect: { height: 20, width: 100, x: 10, y: 40 } },
      kind: "hit",
    });
    expect(activeTab.value?.session.selection).toEqual([
      ["children", 0],
      ["children", 1],
    ]);
  });

  test("an additive click on an already-selected node removes it from the set", async () => {
    await mountReady();
    activeTab.value!.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    channels[0]!.deliver({
      additive: true,
      hit: { path: ["children", 1], rect: { height: 20, width: 100, x: 10, y: 40 } },
      kind: "hit",
    });
    expect(activeTab.value?.session.selection).toEqual([["children", 0]]);
  });

  test("a multi-selection measures every path and draws the others as co-selection boxes", async () => {
    const canvasEl = await mountReady();
    activeTab.value!.session.selection = [
      ["children", 0],
      ["children", 1],
    ];
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const measure = channels[0]!.posts.findLast(ofKind("measure"));
    // The PRIMARY is posted first, so the reply can be matched by path rather than by position.
    expect(measure?.paths).toEqual([
      ["children", 1],
      ["children", 0],
    ]);
    channels[0]!.deliver({
      hits: [
        { path: ["children", 1], rect: { height: 20, width: 100, x: 10, y: 40 } },
        { path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } },
      ],
      kind: "geometry",
      reqId: measure!.reqId,
    });
    const sel = partOf(canvasEl, ".overlay-selection:not(.overlay-coselection)");
    expect(sel.style.top).toBe("40px");
    const co = canvasEl.querySelectorAll(".overlay-coselection");
    expect(co).toHaveLength(1);
    // The first match is the only one, by the length check above.
    expect(partOf(canvasEl, ".overlay-coselection").style.top).toBe("5px");
  });

  test("a selection of ONE draws no co-selection box at all", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } },
      kind: "hit",
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const measure = channels[0]!.posts.findLast(ofKind("measure"));
    expect(measure?.paths).toEqual([["children", 0]]);
    channels[0]!.deliver({
      hits: [{ path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } }],
      kind: "geometry",
      reqId: measure!.reqId,
    });
    expect(canvasEl.querySelectorAll(".overlay-coselection")).toHaveLength(0);
  });

  test("a layoutHit selects the layout chrome, clears the document selection, and labels the box", async () => {
    const { setLayoutSelection } = await import("../src/shell");
    setLayoutSelection(null);
    const canvasEl = await mountReady();

    // Select a real node first — the layout hit has to retire it, not sit beside it.
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 20, width: 100, x: 10, y: 5 } },
      kind: "hit",
    });
    expect(activeTab.value?.session.selection).toEqual([["children", 0]]);

    channels[0]!.deliver({
      hit: {
        className: "",
        layoutFile: "layouts/base.json",
        layoutPath: ["children", 0, "children", 0],
        rect: { height: 21, width: 110, x: 24, y: 12 },
        tagName: "a",
      },
      kind: "layoutHit",
    });

    // Read through the reactive record field by field: `shell.layoutSelection` is a proxy, so
    // Structural matchers compare the handler rather than the hit.
    expect(shell.layoutSelection?.layoutFile).toBe("layouts/base.json");
    expect(shell.layoutSelection?.layoutPath).toEqual(["children", 0, "children", 0]);
    expect(shell.layoutSelection?.tagName).toBe("a");
    expect(activeTab.value?.session.selection).toEqual([]);
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");
    expect(sel.style.left).toBe("24px");

    // And selecting a document node again clears the layout selection.
    channels[0]!.deliver({
      hit: { path: ["children", 1], rect: { height: 20, width: 100, x: 10, y: 5 } },
      kind: "hit",
    });
    expect(shell.layoutSelection).toBeNull();
  });

  test("a hover over a bound block labels its box with what the block draws from data", async () => {
    const canvasEl = await mountReady();
    const label = partOf(partOf(canvasEl, ".overlay-hover"), ".overlay-bound-label");
    channels[0]!.deliver({
      hit: {
        bound: "Title · Post date",
        path: ["children", 1],
        rect: { height: 8, width: 40, x: 2, y: 3 },
      },
      kind: "hover",
    });
    expect(label.style.display).toBe("block");
    expect(label.textContent).toBe("Title · Post date");
    channels[0]!.deliver({
      hit: { path: ["children", 2], rect: { height: 8, width: 40, x: 2, y: 3 } },
      kind: "hover",
    });
    expect(label.style.display).toBe("none");
  });

  test("a chip click is handed on with the tab, the chip's box on screen, and whether its block was chosen", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    const ch = channels[0]!;
    const clicks: CanvasTagClick[] = [];
    setCanvasTagClickHandler((click) => clicks.push(click));
    try {
      const click = {
        active: false,
        kind: "tagClick" as const,
        occurrence: 1,
        path: ["children", 0],
        rect: { height: 10, width: 30, x: 5, y: 7 },
        ref: null,
        source: "${state.x}",
      };
      // The first press on a block: its `hit` replaced another selection, and no caret was in it.
      tab.session.selection = [["children", 3]];
      ch.deliver({ hit: { path: ["children", 0], rect: click.rect }, kind: "hit" });
      ch.deliver(click);
      // The second: the block was the selection before this press's own `hit`.
      ch.deliver({ hit: { path: ["children", 0], rect: click.rect }, kind: "hit" });
      ch.deliver(click);
      // Or the frame says the block held the caret.
      tab.session.selection = [["children", 3]];
      ch.deliver({ hit: { path: ["children", 0], rect: click.rect }, kind: "hit" });
      ch.deliver({ ...click, active: true });
      expect(clicks.map((seen) => seen.chosen)).toEqual([false, true, true]);
      expect(clicks[0]).toMatchObject({
        occurrence: 1,
        path: ["children", 0],
        ref: null,
        source: "${state.x}",
      });
      expect(clicks[0]?.tab.id).toBe(tab.id);
      // The frame's rect, in the parent's viewport: no layout under happy-dom, so the offset is 0.
      expect(clicks[0]?.rect).toEqual({ height: 10, left: 5, top: 7, width: 30 });
    } finally {
      setCanvasTagClickHandler(null);
    }
  });

  test("a chip's box is placed by the frame's offset on screen and its scale", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    // A frame drawn at half size, 100px from the left and 50px from the top of the window.
    stubRect(iframe, { height: 240, left: 100, top: 50, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });
    const clicks: CanvasTagClick[] = [];
    setCanvasTagClickHandler((click) => clicks.push(click));
    try {
      channels[0]!.deliver({
        active: true,
        kind: "tagClick",
        occurrence: 0,
        path: ["children", 0],
        rect: { height: 10, width: 30, x: 5, y: 7 },
        ref: null,
        source: "${state.x}",
      });
      expect(clicks[0]?.tab.id).toBe(tab.id);
      expect(clicks[0]?.rect).toEqual({ height: 20, left: 110, top: 64, width: 60 });
    } finally {
      setCanvasTagClickHandler(null);
    }
  });

  test("the titles the render resolved ride with the render message", async () => {
    resetWorkspaceWithTab();
    resolved = {
      ...structuredClone(DEFAULT_RESOLVED),
      tagTitles: { "item.data.date": "Post date" },
    };
    await mountReady();
    const render = channels[0]!.posts.find((message) => message.kind === "render");
    expect(render?.kind === "render" && render.tagTitles).toEqual({
      "item.data.date": "Post date",
    });
  });

  test("the surface specimen the render resolved rides with the render message", async () => {
    resetWorkspaceWithTab();
    resolved = {
      ...structuredClone(DEFAULT_RESOLVED),
      specimen: { name: "statusbar", variant: "no-document" },
    };
    await mountReady();
    const render = channels[0]!.posts.find((message) => message.kind === "render");
    expect(render?.kind === "render" && render.specimen).toEqual({
      name: "statusbar",
      variant: "no-document",
    });
  });

  test("a render of any other document names no specimen", async () => {
    resetWorkspaceWithTab();
    await mountReady();
    const render = channels[0]!.posts.find((message) => message.kind === "render");
    expect(render?.kind).toBe("render");
    expect(render).not.toHaveProperty("specimen");
  });

  test("a render with no titles carries none", async () => {
    resetWorkspaceWithTab();
    await mountReady();
    const render = channels[0]!.posts.find((message) => message.kind === "render");
    expect(render?.kind).toBe("render");
    expect(render).not.toHaveProperty("tagTitles");
  });

  test("a stylebook host reports no chip and takes no row, even while it still names a tab", async () => {
    const tab = resetWorkspaceWithTab();
    // A host that drew the tab's document, so it carries the tab's identity…
    const canvasEl = await mountReady();
    const ch = channels[0]!;
    ch.deliver({ capabilities: ["rows"], kind: "ready" });
    const clicks: CanvasTagClick[] = [];
    setCanvasTagClickHandler((click) => clicks.push(click));
    const tagClick: Extract<IframeToParent, { kind: "tagClick" }> = {
      active: true,
      kind: "tagClick",
      occurrence: 0,
      path: ["children", 0],
      rect: { height: 1, width: 1, x: 0, y: 0 },
      ref: null,
      source: "${state.x}",
    };
    try {
      ch.deliver(tagClick);
      expect(clicks).toHaveLength(1);
      clicks.length = 0;
      // …is handed the stylebook. Until that render completes it still names the tab, so only the
      // Stylebook gate keeps a specimen's chip or row from reaching the tab's document.
      mountStylebookCanvas(
        2,
        { doc: { tagName: "div" }, pathToTag: new Map(), tagToCardPath: new Map() },
        canvasEl,
        null,
      );
      ch.deliver(tagClick);
      ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 2 });
      expect(clicks).toEqual([]);
      expect(tab.session.ui.activeRows).toEqual({});
    } finally {
      setCanvasTagClickHandler(null);
    }
  });

  test("requestTemplateEval asks the tab's frame and answers with its results and row count", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    const ch = channels[0]!;
    // A frame that never announced `tags` cannot answer: nothing is posted.
    ch.posts.length = 0;
    expect(await requestTemplateEval(tab.id, { path: null, templates: [] })).toBeNull();
    expect(ch.posts).toHaveLength(0);

    ch.deliver({ capabilities: ["tags"], kind: "ready" });
    ch.posts.length = 0;
    const asked = requestTemplateEval(tab.id, {
      formulas: {
        orBlank: { $expression: { operator: "??", target: 1, value: 2 }, parameters: ["v"] },
      },
      path: ["children", 0],
      repeater: ["children", 0],
      templates: [{ id: "now", template: "${state.x}" }],
    });
    const post = ch.posts.find((message) => message.kind === "evalTemplate");
    expect(post).toMatchObject({
      gen: 1,
      path: ["children", 0],
      repeater: ["children", 0],
      templates: [{ id: "now", template: "${state.x}" }],
    });
    expect(Object.keys((post?.kind === "evalTemplate" && post.formulas) || {})).toEqual([
      "orBlank",
    ]);
    const reqId = post?.kind === "evalTemplate" ? post.reqId : -1;
    ch.deliver({
      gen: 1,
      kind: "templateResult",
      reqId,
      results: [{ id: "now", text: "X", type: "string" }],
      rows: { active: 0, drawn: 3, total: 3 },
    });
    expect(await asked).toEqual({
      results: [{ id: "now", text: "X", type: "string" }],
      rows: { active: 0, drawn: 3, total: 3 },
    });
    // A reply nobody is waiting for is dropped.
    ch.deliver({ gen: 1, kind: "templateResult", reqId, results: [] });
  });

  test("requestTemplateEval answers null for another tab, a stale render, and a frame that never replies", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    const ch = channels[0]!;
    ch.deliver({ capabilities: ["tags"], kind: "ready" });
    expect(await requestTemplateEval("another-tab", { path: null, templates: [] })).toBeNull();
    expect(await requestTemplateEval(null, { path: null, templates: [] })).toBeNull();

    ch.posts.length = 0;
    const stale = requestTemplateEval(tab.id, { path: null, templates: [] });
    const post = ch.posts.find((message) => message.kind === "evalTemplate");
    ch.deliver({
      gen: 7,
      kind: "templateResult",
      reqId: post?.kind === "evalTemplate" ? post.reqId : -1,
      results: [],
    });
    expect(await stale).toBeNull();
    // No formulas and no repeater: neither field is sent.
    expect(post).not.toHaveProperty("formulas");
    expect(post).not.toHaveProperty("repeater");

    expect(await requestTemplateEval(tab.id, { path: null, templates: [] }, 5)).toBeNull();
  });

  describe("requestTemplateEval chooses the frame that answers", () => {
    /** Mount a frame for `tabId` in its own stage and say it is ready, with the `tags` capability. */
    async function frameFor(tabId: string, ready = true): Promise<number> {
      const stage = document.createElement("div");
      stage.className = "pane-stage";
      stage.dataset.jxRegion = "pane.primary";
      document.body.append(stage);
      const canvasEl = document.createElement("div");
      stage.append(canvasEl);
      const before = channels.length;
      await mountIframeCanvas(1, {}, canvasEl, null, tabId);
      const at = before;
      if (ready) {
        channels[at]!.deliver({ capabilities: ["tags"], kind: "ready" });
        channels[at]!.deliver({ gen: 1, kind: "renderComplete" });
      }
      channels[at]!.posts.length = 0;
      return at;
    }

    const evalsOf = (at: number): number =>
      channels[at]!.posts.filter((message) => message.kind === "evalTemplate").length;

    test("only a frame drawing the tab, and only one that is ready", async () => {
      const tab = resetWorkspaceWithTab();
      const { openTab } = await import("../src/workspace/workspace");
      const other = openTab({
        document: { tagName: "div" },
        documentPath: "pages/other.json",
        id: "other-tab",
      });
      const notReady = await frameFor(tab.id, false);
      const elsewhere = await frameFor(other.id);
      const answering = await frameFor(tab.id);
      void requestTemplateEval(tab.id, { path: null, templates: [] }, 5);
      expect([evalsOf(notReady), evalsOf(elsewhere), evalsOf(answering)]).toEqual([0, 0, 1]);
      void requestTemplateEval(other.id, { path: null, templates: [] }, 5);
      expect([evalsOf(notReady), evalsOf(elsewhere), evalsOf(answering)]).toEqual([0, 1, 1]);
    });

    test("not a frame that has left the page", async () => {
      const tab = resetWorkspaceWithTab();
      const gone = await frameFor(tab.id);
      document.querySelectorAll("iframe")[gone]?.remove();
      const live = await frameFor(tab.id);
      void requestTemplateEval(tab.id, { path: null, templates: [] }, 5);
      expect([evalsOf(gone), evalsOf(live)]).toEqual([0, 1]);
    });

    test("the frame holding the caret is preferred over the others of the tab", async () => {
      const tab = resetWorkspaceWithTab();
      const first = await frameFor(tab.id);
      const second = await frameFor(tab.id);
      void requestTemplateEval(tab.id, { path: null, templates: [] }, 5);
      expect([evalsOf(first), evalsOf(second)]).toEqual([1, 0]);
      // The second reports the caret in it: it is the one the author is looking at.
      channels[second]!.deliver({ kind: "editStart", path: ["children", 0] });
      channels[first]!.posts.length = 0;
      void requestTemplateEval(tab.id, { path: null, templates: [] }, 5);
      expect([evalsOf(first), evalsOf(second)]).toEqual([0, 1]);
    });
  });

  test("hover draws the hover box unless it coincides with the selection", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    const hover = partOf(canvasEl, ".overlay-hover");

    // A different node → hover box shown.
    channels[0]!.deliver({
      hit: { path: ["children", 1], rect: { height: 8, width: 40, x: 2, y: 3 } },
      kind: "hover",
    });
    expect(hover.style.display).toBe("block");
    expect(hover.style.left).toBe("2px");

    // The selected node → suppressed.
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hover",
    });
    expect(hover.style.display).toBe("none");

    // Cleared on leave.
    channels[0]!.deliver({
      hit: { path: ["children", 1], rect: { height: 8, width: 40, x: 2, y: 3 } },
      kind: "hover",
    });
    channels[0]!.deliver({ hit: null, kind: "hover" });
    expect(hover.style.display).toBe("none");
  });

  test("a render carries the tab's rows: the active ones, the cap and the samples", async () => {
    const tab = resetWorkspaceWithTab();
    tab.session.ui.activeRows = { '["children",0]': 2 };
    tab.session.ui.repeaterRows = 60;
    resolved = { ...DEFAULT_RESOLVED, rowSamples: { '["children",0]': { title: "" } } };
    await mountReady();
    const render = channels[0]!.posts.find((post) => post.kind === "render");
    expect(render).toMatchObject({
      activeRows: { '["children",0]': 2 },
      rowLimit: 60,
      rowSamples: { '["children",0]': { title: "" } },
    });
    // A document with no repeater sends no samples, and a host with no tab the defaults.
    resolved = structuredClone(DEFAULT_RESOLVED);
    const bare = document.createElement("div");
    document.body.append(bare);
    await mountIframeCanvas(2, { tagName: "p" }, bare, null, null, null);
    channels[1]!.deliver({ kind: "ready" });
    const second = channels[1]!.posts.find((post) => post.kind === "render");
    expect(second).toMatchObject({ activeRows: {}, rowLimit: 24 });
    expect(second).not.toHaveProperty("rowSamples");
  });

  test("a row the frame activated is the tab's, and reaches every frame that draws rows", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = await mountReady();
    const ch = channels[0]!;
    ch.deliver({ capabilities: ["rows"], kind: "ready" });
    tab.session.selection = [["children", 0, "map"]];
    await flush();
    ch.posts.length = 0;

    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 2 });
    expect(tab.session.ui.activeRows).toEqual({ '["children",0]': 2 });
    // The same row again writes nothing: the record a pane's effect watches is the same one.
    const held = tab.session.ui.activeRows;
    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 2 });
    expect(tab.session.ui.activeRows).toBe(held);
    // What is not a row index is not recorded.
    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: -1 });
    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 1.5 });
    expect(tab.session.ui.activeRows).toBe(held);

    // The pane's effect posts the map; the selected path now names another row's element.
    postActiveRowsToLiveHosts(tab.session.ui.activeRows, canvasEl.parentElement);
    expect(ch.posts.map((post) => post.kind)).toEqual(["setActiveRows", "measure"]);
    expect(ch.posts[0]).toEqual({ kind: "setActiveRows", rows: { '["children",0]': 2 } });
    expect(ch.posts[1]).toMatchObject({ kind: "measure", paths: [["children", 0, "map"]] });
  });

  test("a second repeater's row is added to the tab's map, and the first's is kept", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    const ch = channels[0]!;
    ch.deliver({ capabilities: ["rows"], kind: "ready" });
    // A press in a nested repeater posts one message per repeater around the pressed node.
    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 2 });
    ch.deliver({ kind: "rowActivated", path: ["children", 0, "map", "children", 1], row: 1 });
    expect(tab.session.ui.activeRows).toEqual({
      '["children",0,"map","children",1]': 1,
      '["children",0]': 2,
    });
  });

  test("postActiveRowsToLiveHosts skips a frame that draws one row, another stage, and a stage that is gone", async () => {
    resetWorkspaceWithTab();
    const canvasEl = await mountReady();
    const ch = channels[0]!;
    ch.posts.length = 0;
    // `mountReady` announced no capability: an older frame build, which would drop the message.
    postActiveRowsToLiveHosts({ a: 1 });
    expect(ch.posts).toHaveLength(0);
    ch.deliver({ capabilities: ["bindingDisplay", "rows"], kind: "ready" });
    ch.posts.length = 0;
    postActiveRowsToLiveHosts({ a: 1 }, document.createElement("div"));
    expect(ch.posts).toHaveLength(0);
    postActiveRowsToLiveHosts({ a: 1 });
    expect(ch.posts.filter((post) => post.kind === "setActiveRows")).toHaveLength(1);
    canvasEl.remove();
    ch.posts.length = 0;
    postActiveRowsToLiveHosts({ a: 2 });
    expect(ch.posts).toHaveLength(0);
  });

  test("a stylebook host draws no document, so a row it reports is nobody's", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    mountStylebookCanvas(
      1,
      { doc: { tagName: "div" }, pathToTag: new Map(), tagToCardPath: new Map() },
      canvasEl,
      null,
    );
    const ch = channels.at(-1)!;
    ch.deliver({ capabilities: ["rows"], kind: "ready" });
    ch.deliver({ kind: "rowActivated", path: ["children", 0], row: 3 });
    expect(tab.session.ui.activeRows).toEqual({});
  });

  test("flipping the binding display re-measures the selection: the page reflows under its box", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    const ch = channels[0]!;
    ch.deliver({ capabilities: ["bindingDisplay"], kind: "ready" });
    tab.session.selection = [["children", 2]];
    await flush();
    ch.posts.length = 0;

    postBindingDisplayToLiveHosts("names");
    // The flip first, then the question: the frame answers with where the element is NOW.
    expect(ch.posts.map((post) => post.kind)).toEqual(["setBindingDisplay", "measure"]);
    expect(ch.posts[1]).toMatchObject({ kind: "measure", paths: [["children", 2]] });
  });

  test("an external selection change asks the iframe to measure it; geometry redraws", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = await mountReady();
    channels[0]!.posts.length = 0; // Drop the initial render post.

    // Selection set from outside the canvas (e.g. the layers panel).
    tab.session.selection = [["children", 2]];
    await flush();
    const measure = channels[0]!.posts.find(ofKind("measure"));
    expect(measure).toMatchObject({ kind: "measure", paths: [["children", 2]] });

    const { reqId } = measure!;
    channels[0]!.deliver({
      hits: [{ path: ["children", 2], rect: { height: 12, width: 30, x: 7, y: 8 } }],
      kind: "geometry",
      reqId,
    });
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");
    expect(sel.style.left).toBe("7px");

    // A stale geometry reply (wrong reqId) is ignored.
    channels[0]!.deliver({ hits: [], kind: "geometry", reqId: reqId - 1 });
    expect(sel.style.display).toBe("block");

    // The matching reqId with no hit clears the box.
    tab.session.selection = [["children", 3]];
    await flush();
    const measure2 = channels[0]!.posts.findLast(ofKind("measure"))!;
    channels[0]!.deliver({ hits: [], kind: "geometry", reqId: measure2.reqId });
    expect(sel.style.display).toBe("none");
  });

  test("clearing the selection hides the box without a round-trip", async () => {
    const tab = resetWorkspaceWithTab();
    const canvasEl = await mountReady();
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");

    tab.session.selection = [];
    await flush();
    expect(sel.style.display).toBe("none");
  });

  test("renderComplete re-measures the current selection", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    tab.session.selection = [["children", 1]];
    await flush();
    channels[0]!.posts.length = 0;

    channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
    expect(channels[0]!.posts.some((p) => p.kind === "measure")).toBe(true);
  });
});

/**
 * What the Data panel's record reads inside the Navigator's effect (`panels/data-explorer.ts`): the
 * canvas's refreshing flag, data scope and binding report. Counts how often it would repaint.
 */
function watchDataPanelInputs() {
  const watched = { count: 0, reset: () => {} };
  const runner = effect(() => {
    const canvas = activeTab.value?.session.canvas;
    void canvas?.refreshing;
    void canvas?.scope;
    void canvas?.bindings;
    watched.count += 1;
  });
  watched.reset = () => {
    watched.count = 0;
  };
  cleanups.push(() => runner.effect.stop());
  return watched;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop();
  }
});

// ─── Data-scope bridge: iframe → parent S.canvas.scope for the data-explorer ─────

describe("iframe canvas dataScope bridge", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("a non-stale dataScope adopts scope into S.canvas and re-renders the left panel", async () => {
    const leftRenders = watchDataPanelInputs();
    await mountReady();
    // Record the DOM's gen (mirrors the real renderComplete → lastRenderedGen path).
    channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
    leftRenders.reset();

    channels[0]!.deliver({
      gen: 1,
      kind: "dataScope",
      scope: { posts: [{ title: "a" }], title: "Home" },
    });

    // The iframe's resolved scope now lives in the parent canvas state (data-explorer reads it).
    expect(activeTab.value!.session.canvas.scope).toEqual({
      posts: [{ title: "a" }],
      title: "Home",
    });
    // The left panel (which hosts the data-explorer) re-rendered to reflect the new scope.
    expect(leftRenders.count).toBe(1);
  });

  test("a STALE-gen dataScope is ignored (scope unchanged, no re-render)", async () => {
    const leftRenders = watchDataPanelInputs();
    await mountReady();
    channels[0]!.deliver({ gen: 4, kind: "renderComplete" });
    activeTab.value!.session.canvas.scope = null;
    leftRenders.reset();

    // Gen 3 != lastRenderedGen (4) → a snapshot from a superseded render must not clobber scope.
    channels[0]!.deliver({
      gen: 3,
      kind: "dataScope",
      scope: { title: "STALE" },
    });

    expect(activeTab.value!.session.canvas.scope).toBeNull();
    expect(leftRenders.count).toBe(0);
  });
});

describe("iframe canvas renderError bridge", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("a Refresh whose render failed stops spinning, and the panel that shows it follows", async () => {
    const watched = watchDataPanelInputs();
    await mountReady();
    activeTab.value!.session.canvas.refreshing = true;
    watched.reset();
    channels[0]!.deliver({ gen: 1, kind: "renderError", message: "boom" });
    expect(activeTab.value!.session.canvas.refreshing).toBe(false);
    expect(watched.count).toBe(1);
  });
});

describe("which renders carry the tab's remote data", () => {
  test("Edit and Design do, and a diff side does not", async () => {
    resetWorkspaceWithTab();
    const sent: Record<string, boolean> = {};
    for (const mode of ["edit", "design", "git-diff"] as const) {
      resolved = {
        ...structuredClone(DEFAULT_RESOLVED),
        mapperCtx: { ...DEFAULT_RESOLVED.mapperCtx, canvasMode: mode },
      };
      const canvasEl = document.createElement("div");
      document.body.append(canvasEl);
      await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
      const channel = channels.at(-1)!;
      channel.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
      const render = channel.posts.findLast(ofKind("render"))!;
      expect(render.mode).toBe(mode);
      sent[mode] = render.remote !== undefined;
    }
    resolved = structuredClone(DEFAULT_RESOLVED);
    expect(sent).toEqual({ design: true, edit: true, "git-diff": false });
  });

  test("a view that runs nothing cannot be the frame that fetches", async () => {
    resetWorkspaceWithTab();
    // A diff side of the tab is drawn first, and must not be named: it would be asked nothing.
    resolved = {
      ...structuredClone(DEFAULT_RESOLVED),
      mapperCtx: { ...DEFAULT_RESOLVED.mapperCtx, canvasMode: "git-diff" },
    };
    const diffEl = document.createElement("div");
    document.body.append(diffEl);
    await mountIframeCanvas(1, { tagName: "div" }, diffEl);
    channels.at(-1)!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    resolved = structuredClone(DEFAULT_RESOLVED);
    const editEl = document.createElement("div");
    document.body.append(editEl);
    await mountIframeCanvas(2, { tagName: "div" }, editEl);
    channels.at(-1)!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    expect(channels.at(-1)!.posts.findLast(ofKind("render"))!.remote?.fetch).toBe(true);
  });

  test("a fetcher whose view stops running lookups hands the role on", async () => {
    resetWorkspaceWithTab();
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(first, second);
    await mountIframeCanvas(1, { tagName: "div" }, first);
    channels[0]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    expect(channels[0]!.posts.findLast(ofKind("render"))!.remote?.fetch).toBe(true);
    // The same host draws the tab as a view that runs nothing, so it is asked for no lookup.
    resolved = {
      ...structuredClone(DEFAULT_RESOLVED),
      mapperCtx: { ...DEFAULT_RESOLVED.mapperCtx, canvasMode: "git-diff" },
    };
    await mountIframeCanvas(2, { tagName: "div" }, first);
    resolved = structuredClone(DEFAULT_RESOLVED);
    await mountIframeCanvas(3, { tagName: "div" }, second);
    channels[1]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    expect(channels[1]!.posts.findLast(ofKind("render"))!.remote?.fetch).toBe(true);
  });

  test("a frame that goes on to draw another tab stops being the first tab's fetcher", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    resetWorkspaceWithTab();
    const tabA = openTab({ document: { tagName: "div" }, documentPath: "/p/a.json", id: "a.json" });
    const tabB = openTab({ document: { tagName: "div" }, documentPath: "/p/b.json", id: "b.json" });
    const left = document.createElement("div");
    const right = document.createElement("div");
    document.body.append(left, right);
    await mountIframeCanvas(1, { tagName: "div" }, left, null, "a.json", tabA);
    channels[0]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    expect(channels[0]!.posts.findLast(ofKind("render"))!.remote).toMatchObject({
      fetch: true,
      session: "a.json:0",
    });
    // The tab moves to the other pane: its old pane's frame draws another tab from here on.
    await mountIframeCanvas(2, { tagName: "div" }, left, null, "b.json", tabB);
    await mountIframeCanvas(3, { tagName: "div" }, right, null, "a.json", tabA);
    channels[1]!.deliver({ capabilities: ["bindingStatus"], kind: "ready" });
    // The only frame drawing the tab is the one that fetches for it, or nothing new ever loads.
    expect(channels[1]!.posts.findLast(ofKind("render"))!.remote).toMatchObject({
      fetch: true,
      session: "a.json:0",
    });
    expect(channels[0]!.posts.findLast(ofKind("render"))!.remote).toMatchObject({
      fetch: true,
      session: "b.json:0",
    });
  });
});

describe("iframe canvas bindingStatus bridge", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("the frame's report is filed on the tab it rendered, and the left panel is drawn again", async () => {
    const leftRenders = watchDataPanelInputs();
    await mountReady();
    leftRenders.reset();
    const report = {
      bindings: [
        { path: ["children", 0], source: "${state.posts.length}", status: "pending" as const },
      ],
      entries: { posts: { status: "pending" as const } },
    };
    channels[0]!.deliver({ gen: 1, kind: "bindingStatus", ...report });
    expect(activeTab.value!.session.canvas.bindings).toEqual(report);
    expect(leftRenders.count).toBe(1);

    // A report from a superseded render describes a picture that is gone.
    channels[0]!.deliver({ bindings: [], entries: {}, gen: 7, kind: "bindingStatus" });
    expect(activeTab.value!.session.canvas.bindings).toEqual(report);
    expect(leftRenders.count).toBe(1);
  });

  test("a Refresh stays out until no entry is loading, not until the first scope arrives", async () => {
    await mountReady();
    const { canvas } = activeTab.value!.session;
    canvas.refreshing = true;
    channels[0]!.deliver({
      bindings: [],
      entries: { posts: { status: "pending" } },
      gen: 1,
      kind: "bindingStatus",
    });
    // The scope the frame posts right after a render still holds `null` for the entry.
    channels[0]!.deliver({ gen: 1, kind: "dataScope", scope: { posts: null } });
    expect(canvas.refreshing).toBe(true);
    channels[0]!.deliver({
      bindings: [],
      entries: { posts: { error: "Not Found", status: "failed" } },
      gen: 1,
      kind: "bindingStatus",
    });
    // A failure is an answer: the Refresh is over.
    expect(canvas.refreshing).toBe(false);

    // With nothing loading, the scope alone ends it, as it always did.
    canvas.refreshing = true;
    channels[0]!.deliver({ gen: 1, kind: "dataScope", scope: { posts: [] } });
    expect(canvas.refreshing).toBe(false);
  });
});

describe("a host that cannot resolve the project's collections", () => {
  test("says so once for the tab, however many lists and renders there are", async () => {
    const { toasts } = await import("../src/services/notify");
    toasts.length = 0;
    resetWorkspaceWithTab();
    // Three collections, as `resolveCanvasDocument` reports them on a host with no backend.
    resolved = { ...structuredClone(DEFAULT_RESOLVED), unresolvedSources: ["a", "b", "c"] };
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    await mountIframeCanvas(2, { tagName: "div" }, canvasEl);
    await mountIframeCanvas(3, { tagName: "main" }, canvasEl);
    const said = toasts.filter((toast) => toast.key === "canvas.sources-unresolved");
    expect(said).toHaveLength(1);
    expect(said[0]!.message).toBe("Some of the project's collections could not be read here.");

    // A host that resolves them all says nothing.
    toasts.length = 0;
    resetWorkspaceWithTab(undefined, { id: "other-tab" });
    resolved = structuredClone(DEFAULT_RESOLVED);
    await mountIframeCanvas(4, { tagName: "div" }, canvasEl);
    expect(toasts).toHaveLength(0);
  });
});

// ─── Live expression eval bridge (M6): evalExpr → evalResult over the channel ────

describe("live expression eval bridge (requestCanvasEval)", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  const EXPRS = [{ id: "0", node: { operator: "+", target: 1, value: 1 } }];

  test("posts evalExpr (reqId + rendered gen) and resolves with the iframe's results", async () => {
    await mountReady();
    const tabId = activeTab.value!.id;
    channels[0]!.posts.length = 0;

    const promise = requestCanvasEval(tabId, EXPRS, ["children", 0]);
    const posted = channels[0]!.posts.find(ofKind("evalExpr"))!;
    expect(posted).toMatchObject({
      contextPath: ["children", 0],
      exprs: EXPRS,
      gen: 1,
      kind: "evalExpr",
    });

    channels[0]!.deliver({
      gen: 1,
      kind: "evalResult",
      reqId: posted.reqId,
      results: [{ id: "0", values: [["", "2"]] }],
    });
    expect(await promise).toEqual([{ id: "0", values: [["", "2"]] }]);
  });

  test("a STALE-gen reply resolves null (values from a superseded render never paint)", async () => {
    await mountReady();
    const tabId = activeTab.value!.id;
    const promise = requestCanvasEval(tabId, EXPRS, null);
    const posted = channels[0]!.posts.find(ofKind("evalExpr"))!;

    // A newer render acks before the reply lands — the reply's gen is now stale.
    channels[0]!.deliver({ gen: 2, kind: "renderComplete" });
    channels[0]!.deliver({
      gen: 1,
      kind: "evalResult",
      reqId: posted.reqId,
      results: [{ id: "0", values: [["", "2"]] }],
    });
    expect(await promise).toBeNull();
  });

  test("resolves null when no live host renders the tab's document", async () => {
    // No mount at all → immediate null (the caller falls back to the snapshot synchronously).
    expect(await requestCanvasEval("test-tab", EXPRS, null)).toBeNull();
    // A null tabId (override docs like git-diff) can never be eval-targeted.
    await mountReady();
    expect(await requestCanvasEval(null, EXPRS, null)).toBeNull();
  });

  test("resolves null when no reply lands within the timeout", async () => {
    await mountReady();
    const tabId = activeTab.value!.id;
    const result = await requestCanvasEval(tabId, EXPRS, null, 10);
    expect(result).toBeNull();
    // A late reply after the timeout is dropped without effect (its resolver is gone).
    const posted = channels[0]!.posts.find(ofKind("evalExpr"))!;
    channels[0]!.deliver({
      gen: 1,
      kind: "evalResult",
      reqId: posted.reqId,
      results: [{ id: "0", values: [["", "2"]] }],
    });
  });

  test("an unknown reqId reply is ignored", async () => {
    await mountReady();
    channels[0]!.deliver({ gen: 1, kind: "evalResult", reqId: 999_999, results: [] });
    // Nothing to assert beyond "no throw" — no pending resolver existed.
  });
});

// ─── Cross-frame surgical patch bridge (Phase 3a) ───────────────────────────────

describe("iframe canvas patch bridge", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  const OPS: JxDocOp[] = [
    { key: "textContent", op: "set-key", path: ["children", 0], value: "hi" },
  ];

  test("postPatchToHosts posts the forward ops with the STAGE's own generation, and counts them", async () => {
    const canvasEl = await mountReady();
    channels[0]!.posts.length = 0;
    /* The generation is resolved from the artboard's own stage, so the artboard has to be ON one.
       `postPatchToHosts` used to take the number as a parameter and a caller with two panes had
       only one to give. */
    const surface = surfaceForPane(PRIMARY_PANE);
    surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
    surface.renderGeneration = 7;

    const count = postPatchToHosts(OPS, activeTab.value?.id ?? null);
    expect(count).toBe(1);
    expect(channels[0]!.posts).toContainEqual({ forwardOps: OPS, gen: 7, kind: "patch" });
    surface.panels.length = 0;
  });

  test("postEntryStateToHosts posts the entry's fields with the stage's generation, and counts them", async () => {
    const canvasEl = await mountReady();
    channels[0]!.posts.length = 0;
    const surface = surfaceForPane(PRIMARY_PANE);
    surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
    surface.renderGeneration = 9;
    const tab = activeTab.value!;
    tab.documentPath = "content/posts/spring.md";
    tab.doc.content.frontmatter = { title: "Spring" };

    expect(postEntryStateToHosts(tab)).toBe(1);
    expect(channels[0]!.posts).toContainEqual({
      gen: 9,
      kind: "entryState",
      value: { $children: [], collection: null, data: { title: "Spring" }, id: "spring" },
    });
    // A tab with no file has no entry to post.
    tab.documentPath = null;
    expect(postEntryStateToHosts(tab)).toBe(0);
    surface.panels.length = 0;
  });

  test("postEntryStateToHosts skips a host with no stage, and drops a disconnected one", async () => {
    const canvasEl = await mountReady();
    const tab = activeTab.value!;
    tab.documentPath = "content/posts/spring.md";
    // Ready, but on no stage: it cannot be named, so it is skipped, counted, and the caller escalates.
    expect(postEntryStateToHosts(tab)).toBe(0);
    expect(canvasPerf.lastEscalationReason).toBe("entry-state-stage-unresolved");
    canvasEl.remove();
    expect(postEntryStateToHosts(tab)).toBe(0);
  });

  test("an Inspector prop edit made with the reactive selection path posts a cloneable patch and does not escalate", async () => {
    /* §4.1: a recorded op is plain data. The Inspector hands a mutator the selection, which is read
       off reactive session state, and the real postMessage structured-clones what it is given. The
       fake channel passes by reference, so the clone is asserted here at the wire. */
    const { initCanvasPatcher } = await import("../src/canvas/canvas-patcher");
    const tab = resetWorkspaceWithTab({
      children: [{ $props: { title: "Local" }, tagName: "x-card" }],
      tagName: "div",
    });
    const canvasEl = await mountReady();
    const surface = surfaceForPane(PRIMARY_PANE);
    surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
    initCanvasPatcher({ renderOverlays: () => {}, scheduleCanvasRender: () => {} });
    resetCanvasPerf();
    try {
      tab.session.selection = [["children", 0]];
      const path = primarySelection(tab.session.selection)!;
      // The premise: without a Proxy here the test would pass against the unfixed recorder too.
      expect(isReactive(path)).toBe(true);
      channels[0]!.posts.length = 0;

      transactDoc(tab, (t) => {
        mutateUpdateProp(t, path, "title", "Regional");
      });

      const patches = postsOfKind(channels[0]!, "patch");
      expect(patches).toHaveLength(1);
      const [patch] = patches;
      expect(() => structuredClone(patch)).not.toThrow();
      const [op] = patch!.forwardOps;
      expect(op).toMatchObject({ key: "$props", op: "set-key", value: { title: "Regional" } });
      // Its own plain array: neither the Proxy nor the array behind it.
      const opPath = op?.op === "set-key" ? op.path : null;
      expect(isReactive(opPath)).toBe(false);
      expect(opPath).toEqual(["children", 0]);
      expect(canvasPerf.lastEscalationReason.startsWith("patch-apply-failed")).toBe(false);
      expect(canvasPerf.escalations).toBe(0);
      expect(canvasPerf.patchedOps).toBe(1);
    } finally {
      setPatchConsumer(null);
      surface.panels.length = 0;
    }
  });

  test("postEntryStateToHosts posts a cloneable value for an entry with a list-valued field", async () => {
    const canvasEl = await mountReady();
    channels[0]!.posts.length = 0;
    const surface = surfaceForPane(PRIMARY_PANE);
    surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
    const tab = activeTab.value!;
    tab.documentPath = "content/posts/spring.md";
    tab.doc.content.frontmatter = { tags: ["garden", "spring"], title: "Spring" };
    // The fields are copied one level deep, so a list read off the reactive tab is still a Proxy.
    expect(isReactive(tab.doc.content.frontmatter.tags)).toBe(true);

    expect(postEntryStateToHosts(tab)).toBe(1);
    const [post] = postsOfKind(channels[0]!, "entryState");
    expect(() => structuredClone(post)).not.toThrow();
    expect(post?.value).toMatchObject({ data: { tags: ["garden", "spring"], title: "Spring" } });
    surface.panels.length = 0;
  });

  test("postPatchToHosts returns 0 when no host is ready, so the caller escalates", async () => {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, {}, canvasEl);
    // No `ready` delivered → the host can't apply a patch yet.
    expect(postPatchToHosts(OPS, activeTab.value?.id ?? null)).toBe(0);
    expect(channels[0]!.posts.some((p) => p.kind === "patch")).toBe(false);
  });

  test("postPatchToHosts drops a host whose iframe has been disconnected", async () => {
    const canvasEl = await mountReady();
    canvasEl.remove(); // Detach the canvas → the iframe is no longer connected.
    expect(postPatchToHosts(OPS, activeTab.value?.id ?? null)).toBe(0);
  });

  test("patchComplete re-measures the current selection", async () => {
    const tab = resetWorkspaceWithTab();
    await mountReady();
    tab.session.selection = [["children", 0]];
    await flush();
    channels[0]!.posts.length = 0;

    channels[0]!.deliver({ gen: 1, kind: "patchComplete" });
    expect(channels[0]!.posts.some((p) => p.kind === "measure")).toBe(true);
  });

  test("patchError escalates the PANE whose frame reported it", async () => {
    const escalated: string[] = [];
    setIframePatchEscalation((paneId) => {
      escalated.push(paneId);
    });
    const canvasEl = await mountReady();
    // In the app this artboard is always in some pane's stage — that is what names the pane.
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: "base" }));

    channels[0]!.deliver({ gen: 1, kind: "patchError", message: "nope" });
    expect(escalated).toEqual([PRIMARY_PANE]);
    canvasPanels.length = 0;
  });

  test("patchError from a frame no pane still claims escalates nothing", async () => {
    // The panel list was already replaced by a newer pass, so that pass IS the full render — a
    // Global schedule here would rebuild a stage that is not stale.
    const escalated: string[] = [];
    setIframePatchEscalation((paneId) => {
      escalated.push(paneId);
    });
    await mountReady();
    channels[0]!.deliver({ gen: 1, kind: "patchError", message: "nope" });
    expect(escalated).toEqual([]);
  });

  test("forwardKey re-dispatches a synthetic keydown on the editor document", async () => {
    await mountReady();
    const seen: KeyboardEvent[] = [];
    const onKey = (e: KeyboardEvent) => seen.push(e);
    document.addEventListener("keydown", onKey);
    shell.lastUsedRegion = "inspector";
    channels[0]!.deliver({
      event: {
        altKey: false,
        code: "KeyZ",
        ctrlKey: true,
        key: "z",
        metaKey: false,
        shiftKey: false,
      },
      kind: "forwardKey",
    });
    document.removeEventListener("keydown", onKey);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.key).toBe("z");
    expect(seen[0]!.ctrlKey).toBe(true);
    expect(seen[0]!.code).toBe("KeyZ");
    // A key pressed in the frame is a use of the pane, which is where F6 then steps from.
    // SAFETY: widens the value narrowed by the assignment above; the message has since set it.
    expect(shell.lastUsedRegion as string).toBe("pane");
  });
});

// ─── Inline-edit bridge: the iframe runs the session, the parent applies (Phase 4b) ─────

describe("iframe canvas inline-edit bridge", () => {
  const docChildren = () => elementChildren(activeTab.value!.doc.document);

  beforeEach(() => {
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "Hi" }], tagName: "div" });
  });

  test("editCommit applies the committed content to the live document", async () => {
    await mountReady();
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "Edited",
    });
    expect(docChildren()[0]!.textContent).toBe("Edited");
  });

  test("a format-backed tab ships its caret vocabulary with the render", async () => {
    // Which tags hold a caret is a property of the DOCUMENT, so it rides with the render rather
    // Than being baked into the frame.
    const { seedMarkdownFormat } = await import("./format-fixture");
    const { setFormats } = await import("../src/format/format-host");
    seedMarkdownFormat();
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "Hi" }], tagName: "div" });
    activeTab.value!.doc.sourceFormat = "Markdown";

    await mountReady();
    const render = channels[0]!.posts.find(ofKind("render"));
    expect(render?.editableTags).toBeDefined();
    // Markdown's own verdicts: a paragraph holds a caret, a blockquote holds paragraphs, and a
    // Link is markup inside a block rather than a block.
    expect(render!.editableTags!.p).toBe(true);
    expect(render!.editableTags!.blockquote).toBe(false);
    expect(render!.editableTags!.a).toBe(false);
    // Tags markdown never mentions are left to the studio's own metadata.
    expect(render!.editableTags!.figcaption).toBeUndefined();
    // The same format names the inline tags a paste keeps inside a paragraph, in its own order.
    expect(render!.inlineTags).toEqual(["em", "strong", "del", "code", "a", "img", "br"]);
    setFormats([]);
  });

  test("a native tab ships none — the built-in vocabulary answers alone", async () => {
    const { setFormats } = await import("../src/format/format-host");
    setFormats([]);
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "Hi" }], tagName: "div" });
    await mountReady();
    const render = channels[0]!.posts.find(ofKind("render"));
    expect(render).toBeDefined();
    expect(render!.editableTags).toBeUndefined();
    expect(render!.inlineTags).toBeUndefined();
  });

  test("flushCanvasEdits asks the frame to commit, and resolves on its acknowledgement", async () => {
    // A save must never serialize the document while the words the author just typed are still
    // Sitting in the caret's block waiting for the idle tick.
    await mountReady();
    channels[0]!.posts.length = 0;
    const done = flushCanvasEdits(activeTab.value!.id);

    const req = channels[0]!.posts.find(ofKind("flushEdits"));
    expect(req).toBeDefined();

    let settled = false;
    void done.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false); // Still waiting on the frame.

    channels[0]!.deliver({ kind: "flushComplete", reqId: req!.reqId });
    await done;
    expect(settled).toBe(true);
  });

  test("flushCanvasEdits resolves immediately when no frame renders that tab", async () => {
    await mountReady();
    channels[0]!.posts.length = 0;
    await flushCanvasEdits("some-other-tab");
    expect(channels[0]!.posts.some((p) => p.kind === "flushEdits")).toBe(false);
  });

  test("flushCanvasEdits gives up after its timeout rather than hanging the save", async () => {
    // A wedged frame must not be able to block saving.
    await mountReady();
    await flushCanvasEdits(activeTab.value!.id, 10);
  });

  test("a stale flushComplete is ignored", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "flushComplete", reqId: 999_999 });
    // No throw, no state change — the reqId map simply has no entry.
    expect(true).toBe(true);
  });

  test("editSplit applies and re-enters on the new paragraph once the DOM acks", async () => {
    await mountReady();
    channels[0]!.posts.length = 0;
    channels[0]!.deliver({
      after: { textContent: "lo" },
      before: { textContent: "Hi" },
      kind: "editSplit",
      path: ["children", 0],
    });
    expect(docChildren()).toHaveLength(2);
    expect(docChildren()[1]).toMatchObject({ tagName: "p", textContent: "lo" });
    // Re-entry is DEFERRED until the iframe acks the DOM that contains the new paragraph — an
    // Immediate enterEdit would race an escalated async full render.
    expect(channels[0]!.posts.some((p) => p.kind === "enterEdit")).toBe(false);
    channels[0]!.deliver({ gen: 1, kind: "patchComplete" });
    expect(channels[0]!.posts).toContainEqual({ kind: "enterEdit", path: ["children", 1] });
  });

  test("editSplit re-entry flushes on an ESCALATED renderComplete at a bumped gen", async () => {
    await mountReady();
    channels[0]!.posts.length = 0;
    channels[0]!.deliver({
      after: { textContent: "lo" },
      before: { textContent: "Hi" },
      kind: "editSplit",
      path: ["children", 0],
    });
    // A patchError must NOT flush (the escalation's render is still coming)…
    channels[0]!.deliver({ gen: 1, kind: "patchError", message: "x" });
    expect(channels[0]!.posts.some((p) => p.kind === "enterEdit")).toBe(false);
    // …the escalated full render (bumped gen) does.
    channels[0]!.deliver({ gen: 2, kind: "renderComplete" });
    expect(channels[0]!.posts).toContainEqual({ kind: "enterEdit", path: ["children", 1] });
  });

  test("editSplit re-entry is suppressed when the host's tab is no longer active", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    await mountReady();
    channels[0]!.deliver({
      after: { textContent: "lo" },
      before: { textContent: "Hi" },
      kind: "editSplit",
      path: ["children", 0],
    });
    // The split landed in the originating tab, but the user has since switched tabs — re-entering
    // Would target a different document's DOM.
    openTab({ document: { tagName: "div" }, id: "other-tab" });
    channels[0]!.posts.length = 0;
    channels[0]!.deliver({ gen: 1, kind: "patchComplete" });
    expect(channels[0]!.posts.some((p) => p.kind === "enterEdit")).toBe(false);
  });

  /*
   * "No longer active" and "no longer shown here" are the same question with one stage and
   * different questions with two, and the test above cannot tell them apart: `openTab` moves the
   * pane's displayed tab AND the focus in one step, so it passes either way.
   *
   * This is the case that separates them. The side pane still displays the tab it owes a caret to;
   * the primary merely holds focus. Asking the focus drops the caret the user is mid-word in.
   */
  test("a host still showing its tab re-enters, even when the other pane has focus", async () => {
    const { focusPane, openTab, splitRight } = await import("../src/workspace/workspace");
    await mountReady();

    // A SECOND host, in the secondary pane's own stage — the pane that will lose focus. The first
    // Host stays in the primary, which is what `mountReady` registers.
    const sideTab = openTab({
      document: { tagName: "div" },
      documentPath: "side.json",
      id: "side-tab",
    });
    activateTab(sideTab.id);
    splitRight();
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);

    const sideStage = document.createElement("div");
    sideStage.className = "pane-stage";
    sideStage.dataset.jxRegion = "pane.secondary";
    document.body.append(sideStage);
    registerCanvasSurface(SECONDARY_PANE, sideStage);
    const sideCanvas = document.createElement("div");
    sideStage.append(sideCanvas);
    await mountIframeCanvas(1, {}, sideCanvas, null, sideTab.id);
    const side = channels.at(-1)!;
    side.deliver({ kind: "ready" });
    side.deliver({ gen: 1, kind: "renderComplete" });

    side.deliver({
      after: { textContent: "lo" },
      before: { textContent: "Hi" },
      kind: "editSplit",
      path: ["children", 0],
    });

    // Focus leaves for the primary. The side pane still DISPLAYS the tab this host owes a caret to.
    focusPane(PRIMARY_PANE);
    expect(workspace.activeTabId).not.toBe(sideTab.id);
    side.posts.length = 0;
    side.deliver({ gen: 1, kind: "patchComplete" });

    expect(side.posts).toContainEqual({ kind: "enterEdit", path: ["children", 1] });
  });

  test("editInsert applies and re-enters on the resulting path once the DOM acks", async () => {
    await mountReady();
    channels[0]!.posts.length = 0;
    channels[0]!.deliver({
      cmd: { description: "", label: "Heading 2", tag: "h2" },
      commitData: { textContent: "Hi" },
      kind: "editInsert",
      path: ["children", 0],
    });
    expect(docChildren()[1]!.tagName).toBe("h2");
    channels[0]!.deliver({ gen: 1, kind: "patchComplete" });
    expect(channels[0]!.posts).toContainEqual({ kind: "enterEdit", path: ["children", 1] });
  });

  test("editCommit routes to the ORIGINATING tab when it races a tab switch (the bleed)", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const canvasEl = await mountReady();
    // The user switches to tab B; the host is re-mounted for B but the iframe has NOT acked yet —
    // Its DOM (and any live edit session) still belongs to tab A.
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B text" }], tagName: "div" },
      id: "tab-b",
    });
    await mountIframeCanvas(2, {}, canvasEl, null, tabB.id);
    // The in-flight commit from tab A's session drains BEFORE renderComplete(2) on the FIFO.
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "A text edited",
    });
    // Tab A got the edit; tab B is untouched.
    expect(elementChildren(tabA.doc.document)[0]!.textContent).toBe("A text edited");
    expect(elementChildren(tabB.doc.document)[0]!.textContent).toBe("B text");
    // After the ack flips the identity, commits route to tab B.
    channels[0]!.deliver({ gen: 2, kind: "renderComplete" });
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "B text edited",
    });
    expect(elementChildren(tabB.doc.document)[0]!.textContent).toBe("B text edited");
    expect(workspace.activeTabId).toBe("tab-b");
  });

  test("editCommit is dropped when the originating tab has been closed", async () => {
    const { closeAllTabs, openTab } = await import("../src/workspace/workspace");
    await mountReady();
    closeAllTabs();
    const fresh = openTab({
      document: { children: [{ tagName: "p", textContent: "fresh" }], tagName: "div" },
      id: "fresh-tab",
    });
    // The host still carries the CLOSED tab's identity — the late commit must go nowhere.
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "ghost",
    });
    expect(elementChildren(fresh.doc.document)[0]!.textContent).toBe("fresh");
  });

  test("editCommitProp persists into the instance's $props on the live document", async () => {
    resetWorkspaceWithTab({
      children: [{ $props: { title: "Local" }, tagName: "x-card" }],
      tagName: "div",
    });
    await mountReady();
    channels[0]!.deliver({
      kind: "editCommitProp",
      path: ["children", 0],
      prop: "title",
      value: "Regional",
    });
    const card = elementChildren(activeTab.value!.doc.document)[0]!;
    expect(card.$props?.title).toBe("Regional");
  });

  test("editCommitField writes the typed text to the entry's field, through the Entry tab's commit", async () => {
    /* The tab here keeps its fields on the document root (a JSON document), which is the record
       `commitEntryTextField` writes for such a tab; a Markdown entry's are its frontmatter. */
    resetWorkspaceWithTab({ children: [], tagName: "div", title: "Draft" });
    await mountReady();
    // With no writer registered (studio init registers one), the message is dropped.
    channels[0]!.deliver({ field: "title", kind: "editCommitField", value: "Ignored" });
    expect(activeTab.value!.doc.document.title).toBe("Draft");
    setEntryFieldWriter(commitEntryTextField);
    channels[0]!.deliver({ field: "title", kind: "editCommitField", value: "Spring planting" });
    expect(activeTab.value!.doc.document.title).toBe("Spring planting");
  });

  test("while the Code view holds the document, canvas typing is not kept and the author is told", async () => {
    resetWorkspaceWithTab({
      children: [{ $props: { title: "Local" }, tagName: "x-card" }],
      tagName: "div",
      title: "Draft",
    });
    // The artboard is in a pane's stage, which is what names the pane to draw again.
    const redrawn: string[] = [];
    setIframePatchEscalation((paneId) => redrawn.push(paneId));
    canvasPanels.push(stagePanel({ canvas: await mountReady(), mediaName: "base" }));
    setEntryFieldWriter(commitEntryTextField);
    const { resetNotifications, toasts } = await import("../src/services/notify");
    resetNotifications();
    const told = () => toasts.filter((n) => n.message.startsWith("The Code view holds"));
    setTransactGate(() => "source-canonical");
    try {
      channels[0]!.deliver({ kind: "editInput" });
      expect(activeTab.value!.doc.dirty).toBeFalsy();
      channels[0]!.deliver({
        kind: "editCommitProp",
        path: ["children", 0],
        prop: "title",
        value: "Typed",
      });
      expect(told()).toHaveLength(1);
      resetNotifications();
      channels[0]!.deliver({ field: "title", kind: "editCommitField", value: "Typed" });
      expect(told()).toHaveLength(1);
      expect(redrawn).toEqual([PRIMARY_PANE]);
      resetNotifications();
    } finally {
      setTransactGate(null);
      canvasPanels.length = 0;
    }
    const doc = activeTab.value!.doc.document;
    expect(elementChildren(doc)[0]!.$props?.title).toBe("Local");
    expect(doc.title).toBe("Draft");
  });

  test("editPickEntryImage asks the registered picker for the field, in the host's tab", async () => {
    resetWorkspaceWithTab({ children: [], tagName: "div" });
    await mountReady();
    const asked: [string, string][] = [];
    setEntryImagePicker((tab, field) => asked.push([tab.id, field]));
    channels[0]!.deliver({ field: "image", kind: "editPickEntryImage" });
    expect(asked).toEqual([[activeTab.value!.id, "image"]]);
  });

  test("an in-place prop commit is echo-suppressed — the caret must survive it", async () => {
    // A $props change re-renders the whole instance, which would tear out the nested editing host
    // The user is typing in. This is why the suppression exists, and the next test is why it needs
    // Undoing on release.
    resetWorkspaceWithTab({
      children: [{ $props: { title: "Local" }, tagName: "x-card" }],
      tagName: "div",
    });
    await mountReady();
    channels[0]!.posts.length = 0;
    channels[0]!.deliver({
      inPlace: true,
      kind: "editCommitProp",
      path: ["children", 0],
      prop: "title",
      value: "Regional",
    });
    expect(channels[0]!.posts.filter((m) => m.kind === "patch")).toEqual([]);
  });

  describe("re-rendering the instance when the release commit no-ops", () => {
    /* The tick wrote and its patch was suppressed so the caret would survive; the release then
       posts the SAME string, the apply legitimately declines to transact, and — before this — no
       patch was ever generated. The canvas kept showing pre-edit output while the document held the
       new value: empty a heading and it stays visibly empty, and any second place the component
       renders that prop keeps the old text.

       The decision is tested here rather than the post: postPatchToHosts needs a resolvable stage
       that this harness does not build, and it is covered on its own. What was wrong is the state
       machine — three conditions that have to agree. */
    const AT = '["children",0]';

    test("a suppressed in-place commit followed by a no-op release reconciles", () => {
      expect(needsReleaseReconcile(false, AT, AT)).toBe(true);
    });

    test("a release that DID transact is not reconciled — its own patch is the redraw", () => {
      expect(needsReleaseReconcile(true, AT, AT)).toBe(false);
    });

    test("a release with nothing suppressed behind it reconciles nothing", () => {
      // Type-and-leave inside the idle window: there was never a suppressed render to make good.
      expect(needsReleaseReconcile(false, null, AT)).toBe(false);
    });

    test("a suppressed commit on a DIFFERENT instance does not reconcile this one", () => {
      // Two prop sessions in a row: the pending path must be matched, not merely present, or
      // Releasing the second would rebuild the first.
      expect(needsReleaseReconcile(false, '["children",1]', AT)).toBe(false);
    });
  });

  test("the reconciling patch of a no-op release carries a cloneable $props", async () => {
    /* The instance is re-sent from the document, and the document is reactive: `node.$props` read
       there is a Proxy, which the real postMessage refuses (§4.1). */
    const tab = resetWorkspaceWithTab({
      children: [{ $props: { tags: ["a", "b"], title: "Local" }, tagName: "x-card" }],
      tagName: "div",
    });
    const canvasEl = await mountReady();
    const surface = surfaceForPane(PRIMARY_PANE);
    surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
    try {
      const commit = { kind: "editCommitProp" as const, path: ["children", 0], prop: "title" };
      // The idle tick writes and its patch is suppressed; the release posts the same string.
      channels[0]!.deliver({ ...commit, inPlace: true, value: "Regional" });
      channels[0]!.posts.length = 0;
      channels[0]!.deliver({ ...commit, value: "Regional" });

      expect(isReactive(elementChildren(tab.doc.document)[0]!.$props)).toBe(true);
      const patches = postsOfKind(channels[0]!, "patch");
      expect(patches).toHaveLength(1);
      expect(() => structuredClone(patches[0])).not.toThrow();
      expect(patches[0]!.forwardOps).toEqual([
        {
          key: "$props",
          op: "set-key",
          path: ["children", 0],
          value: { tags: ["a", "b"], title: "Regional" },
        },
      ]);
    } finally {
      surface.panels.length = 0;
    }
  });

  describe("a commit that would store a binding's value in its place", () => {
    /* A string member of `children` is drawn resolved, so the frame commits "Hello Ada" for a block
       that holds `${state.name}`. The apply refuses it; the host owns the canvas and the toast. */
    const bound = () => ({
      children: [{ children: ["Hello ", "${state.name}"], tagName: "p" }],
      state: { name: "Ada" },
      tagName: "div",
    });
    const drawn = { children: null, path: ["children", 0], textContent: "Hello Ada" };

    async function mountBound() {
      const tab = resetWorkspaceWithTab(bound());
      const canvasEl = await mountReady();
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
      channels[0]!.posts.length = 0;
      return { ch: channels[0]!, surface, tab };
    }

    test("leaves the document alone, draws the block again from it, and says so", async () => {
      const { toasts } = await import("../src/services/notify");
      toasts.length = 0;
      const { ch, surface, tab } = await mountBound();
      try {
        ch.deliver({ ...drawn, kind: "editCommit" });

        expect(tab.doc.document).toEqual(bound());
        const patches = postsOfKind(ch, "patch");
        expect(patches).toHaveLength(1);
        expect(() => structuredClone(patches[0])).not.toThrow();
        expect(patches[0]!.forwardOps).toEqual([
          {
            key: "children",
            op: "set-key",
            path: ["children", 0],
            value: bound().children[0]!.children,
          },
        ]);
        expect(toasts.map((toast) => toast.key)).toEqual(["canvas.binding-kept"]);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("an idle-tick commit is redrawn too: its echo is not suppressed", async () => {
      const { ch, surface } = await mountBound();
      try {
        ch.deliver({ ...drawn, inPlace: true, kind: "editCommit" });
        const patches = postsOfKind(ch, "patch");
        expect(patches).toHaveLength(1);
        expect(patches[0]!.echoPaths).toBeUndefined();
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("the commit the frame posts while closing the session is not redrawn again", async () => {
      // The redraw replaces the block the caret is in; the frame commits once more on the way out.
      const { ch, surface, tab } = await mountBound();
      try {
        ch.deliver({ ...drawn, inPlace: true, kind: "editCommit" });
        ch.deliver({ ...drawn, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(1);

        // Once the frame has answered, the next refusal is a new one.
        ch.deliver({ gen: 1, kind: "patchComplete" });
        ch.deliver({ ...drawn, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(2);
        expect(tab.doc.document).toEqual(bound());

        // A patch the frame could not apply is an answer as well.
        ch.deliver({ gen: 1, kind: "patchError", message: "x" });
        ch.deliver({ ...drawn, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(3);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("an older patch's answer does not stand for the redraw's", async () => {
      /* One unrelated patch is in flight when the commit is refused. The frame answers in order, so
         its first answer is for that patch: the redraw has not landed, and the commit the frame
         posts while closing the session for it must not be answered with a second redraw. */
      const { ch, surface, tab } = await mountBound();
      try {
        postPatchToHosts(
          [{ key: "className", op: "set-key", path: ["children", 0], value: "x" }],
          tab.id,
        );
        ch.deliver({ ...drawn, inPlace: true, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(2);

        ch.deliver({ gen: 1, kind: "patchComplete" });
        ch.deliver({ ...drawn, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(2);

        // The redraw's own answer: from here a refusal is a new one.
        ch.deliver({ gen: 1, kind: "patchComplete" });
        ch.deliver({ ...drawn, kind: "editCommit" });
        expect(postsOfKind(ch, "patch")).toHaveLength(3);
        expect(tab.doc.document).toEqual(bound());
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("with no canvas to redraw, a later refusal still asks", async () => {
      // No stage resolves, so nothing is posted and nothing is in flight to wait for.
      const tab = resetWorkspaceWithTab(bound());
      await mountReady();
      const ch = channels[0]!;
      ch.posts.length = 0;
      ch.deliver({ ...drawn, kind: "editCommit" });
      expect(postsOfKind(ch, "patch")).toHaveLength(0);
      expect(needsRefusalRedraw(null, ch, '["children",0]')).toBe(true);
      expect(tab.doc.document).toEqual(bound());
    });

    test("a split and a slash insert are refused the same way", async () => {
      const { ch, surface, tab } = await mountBound();
      try {
        ch.deliver({
          after: { textContent: "Ada" },
          before: { textContent: "Hello " },
          kind: "editSplit",
          path: ["children", 0],
        });
        ch.deliver({ gen: 1, kind: "patchComplete" });
        ch.deliver({
          cmd: { description: "", label: "Heading", tag: "h2" },
          commitData: { textContent: "Hello Ada" },
          kind: "editInsert",
          path: ["children", 0],
        });
        ch.deliver({ gen: 1, kind: "patchComplete" });
        expect(tab.doc.document).toEqual(bound());
        expect(postsOfKind(ch, "patch")).toHaveLength(2);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("a range replace over the block is refused the same way; a merge keeps the binding", async () => {
      const two = () => ({
        children: [
          { children: ["Hello ", "${state.name}"], tagName: "p" },
          { tagName: "p", textContent: "Tail" },
        ],
        state: { name: "Ada" },
        tagName: "div",
      });
      const tab = resetWorkspaceWithTab(two());
      const canvasEl = await mountReady();
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
      const ch = channels[0]!;
      ch.posts.length = 0;
      try {
        // "Hello Ada" on the canvas: offset 8 is inside the stored template.
        ch.deliver({
          between: [],
          from: { offset: 8, path: ["children", 0] },
          kind: "editRangeReplace",
          text: "",
          to: { offset: 2, path: ["children", 1] },
        });
        expect(tab.doc.document).toEqual(two());
        const patches = postsOfKind(ch, "patch");
        expect(patches).toHaveLength(1);
        expect(patches[0]!.forwardOps).toEqual([
          {
            key: "children",
            op: "set-key",
            path: ["children", 0],
            value: two().children[0]!.children,
          },
        ]);
        ch.deliver({ gen: 1, kind: "patchComplete" });

        // A merge joins what is stored, so there is nothing to refuse and the binding is kept.
        ch.deliver({ fromPath: ["children", 1], intoPath: ["children", 0], kind: "editMerge" });
        // The whole-template member stays a member: joined to "Tail" an array there is printed.
        expect(tab.doc.document.children).toEqual([
          { children: ["Hello ", "${state.name}", "Tail"], tagName: "p" },
        ]);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("a deletion the frame reports is passed on, so each of the four writes may drop the chip", async () => {
      const two = () => ({
        children: [
          { children: ["Hello ", "${state.name}"], tagName: "p" },
          { tagName: "p", textContent: "Tail" },
        ],
        state: { name: "Ada" },
        tagName: "div",
      });
      const removedTags = ["${state.name}"];
      /** Deliver `message` to a fresh canvas over `two()`; returns the blocks it left. */
      const after = async (message: IframeToParent) => {
        channels.length = 0;
        const tab = resetWorkspaceWithTab(two());
        const canvasEl = await mountReady();
        const surface = surfaceForPane(PRIMARY_PANE);
        surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
        const ch = channels[0]!;
        try {
          ch.deliver(message);
          return tab.doc.document.children;
        } finally {
          surface.panels.length = 0;
          ch.deliver({ gen: 1, kind: "patchComplete" });
        }
      };
      const { toasts } = await import("../src/services/notify");
      toasts.length = 0;
      const tail = { tagName: "p", textContent: "Tail" };
      const commit: Extract<IframeToParent, { kind: "editCommit" }> = {
        children: null,
        kind: "editCommit",
        path: ["children", 0],
        textContent: "Hello ",
      };
      expect(await after({ ...commit, removedTags })).toEqual([
        { tagName: "p", textContent: "Hello " },
        tail,
      ]);
      const split: Extract<IframeToParent, { kind: "editSplit" }> = {
        after: { textContent: "" },
        before: { textContent: "Hello " },
        kind: "editSplit",
        path: ["children", 0],
      };
      expect(await after({ ...split, removedTags })).toEqual([
        { tagName: "p", textContent: "Hello " },
        { tagName: "p", textContent: "" },
        tail,
      ]);
      const insert: Extract<IframeToParent, { kind: "editInsert" }> = {
        cmd: { description: "", label: "Heading", tag: "h2" },
        commitData: { textContent: "Hello " },
        kind: "editInsert",
        path: ["children", 0],
      };
      const inserted = await after({ ...insert, removedTags });
      expect(Array.isArray(inserted) ? inserted : []).toHaveLength(3);
      expect(Array.isArray(inserted) ? inserted[0] : null).toEqual({
        tagName: "p",
        textContent: "Hello ",
      });
      const range: Extract<IframeToParent, { kind: "editRangeReplace" }> = {
        between: [],
        from: { offset: 6, path: ["children", 0] },
        kind: "editRangeReplace",
        text: "",
        to: { offset: 1, path: ["children", 1] },
      };
      expect(await after({ ...range, removedTags })).toEqual([
        { tagName: "p", textContent: "Hello ail" },
      ]);
      expect(toasts).toHaveLength(0);
      // Unreported, each of the four is a binding lost that nobody deleted.
      for (const message of [commit, split, insert, range]) {
        expect(await after(message)).toEqual(two().children);
      }
      expect(toasts.map((toast) => toast.key)).toEqual(["canvas.binding-kept"]);
    });

    test("a merge that cannot be stored is refused aloud, and says why", async () => {
      const two = () => ({
        children: [
          { tagName: "p", textContent: "${state.name}" },
          { children: [{ tagName: "strong", textContent: "x" }, " y"], tagName: "p" },
        ],
        state: { name: "Ada" },
        tagName: "div",
      });
      const { toasts } = await import("../src/services/notify");
      toasts.length = 0;
      const tab = resetWorkspaceWithTab(two());
      const canvasEl = await mountReady();
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
      const ch = channels[0]!;
      ch.posts.length = 0;
      try {
        ch.deliver({ fromPath: ["children", 1], intoPath: ["children", 0], kind: "editMerge" });
        expect(tab.doc.document).toEqual(two());
        // The block it would have written is drawn again from the document, by the key that holds it.
        expect(postsOfKind(ch, "patch").map((patch) => patch.forwardOps)).toEqual([
          [{ key: "textContent", op: "set-key", path: ["children", 0], value: "${state.name}" }],
        ]);
        expect(toasts.map((toast) => toast.message)).toEqual([
          "That edit would have left a binding on its own beside other content, where a list it reads is drawn as elements instead of text, so the text was left as it is. Keep some text next to the binding.",
        ]);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("a commit that only re-spells the block draws it again and says nothing", async () => {
      const spelled = () => ({
        children: [{ children: ["Hello ", "world", { tagName: "br" }], tagName: "p" }],
        tagName: "div",
      });
      const { toasts } = await import("../src/services/notify");
      toasts.length = 0;
      const tab = resetWorkspaceWithTab(spelled());
      const canvasEl = await mountReady();
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
      const ch = channels[0]!;
      ch.posts.length = 0;
      try {
        // The canvas joined the two text nodes: the same content, one member short.
        const joined = ["Hello world", { tagName: "br" }];
        ch.deliver({
          children: joined,
          kind: "editCommit",
          path: ["children", 0],
          textContent: null,
        });
        expect(tab.doc.document).toEqual(spelled());
        expect(tab.doc.dirty).toBeFalsy();
        expect(postsOfKind(ch, "patch").map((patch) => patch.forwardOps)).toEqual([
          [
            {
              key: "children",
              op: "set-key",
              path: ["children", 0],
              value: spelled().children[0]!.children,
            },
          ],
        ]);
        expect(toasts).toHaveLength(0);
        // The session the redraw closes commits the same thing once more: already answered.
        ch.deliver({
          children: joined,
          kind: "editCommit",
          path: ["children", 0],
          textContent: null,
        });
        expect(postsOfKind(ch, "patch")).toHaveLength(1);
      } finally {
        surface.panels.length = 0;
        ch.deliver({ gen: 1, kind: "patchComplete" });
      }
    });

    test("needsRefusalRedraw: only the same block of the same host is already answered", () => {
      const host = {};
      const pending = { host, path: "a" };
      expect(needsRefusalRedraw(null, host, "a")).toBe(true);
      expect(needsRefusalRedraw(pending, host, "a")).toBe(false);
      expect(needsRefusalRedraw(pending, host, "b")).toBe(true);
      expect(needsRefusalRedraw(pending, {}, "a")).toBe(true);
    });
  });

  describe("the end of a prop session draws the instance again", () => {
    /* An ordinary `$props` patch reaches the instance as an in-place prop write (§4.1), and a write
       of the value the instance already holds draws nothing, so the marker would go on showing
       what was typed into it. A release therefore names the instance in its patch's `redrawPaths`:
       on the release's OWN patch when it transacts, and on the no-diff `set-key $props` that
       reconciles a suppressed in-place commit when it does not. */
    const PATH = ["children", 0];
    const commit = { kind: "editCommitProp" as const, path: PATH, prop: "title" };
    // Any later patch for the same tab, posted the way the document patcher posts one.
    const LATER: JxDocOp[] = [{ key: "textContent", op: "set-key", path: PATH, value: "hi" }];

    /**
     * Run `run` against a staged x-card instance.
     *
     * `patcher` installs the real document patcher, the only thing that turns a transaction into a
     * patch: without it a transacting release has no patch consumer and posts nothing of its own.
     */
    async function withStage(
      run: (tab: ReturnType<typeof resetWorkspaceWithTab>) => void,
      patcher = false,
    ): Promise<void> {
      const tab = resetWorkspaceWithTab({
        children: [{ $props: { tags: ["a", "b"], title: "Local" }, tagName: "x-card" }],
        tagName: "div",
      });
      const canvasEl = await mountReady();
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: canvasEl, ready: true }));
      if (patcher) {
        const { initCanvasPatcher } = await import("../src/canvas/canvas-patcher");
        initCanvasPatcher({ renderOverlays: () => {}, scheduleCanvasRender: () => {} });
        resetCanvasPerf();
      }
      try {
        channels[0]!.posts.length = 0;
        run(tab);
      } finally {
        setPatchConsumer(null);
        surface.panels.length = 0;
      }
    }

    test("a release that transacts posts ONE patch, its own, naming the instance to redraw", async () => {
      await withStage((tab) => {
        const path = [...PATH];
        channels[0]!.deliver({ ...commit, path, value: "Regional" });

        const live = elementChildren(tab.doc.document)[0]!.$props;
        expect(live?.title).toBe("Regional");
        expect(isReactive(live)).toBe(true);

        // The transaction's patch is the redraw: no reconcile follows it.
        const patches = postsOfKind(channels[0]!, "patch");
        expect(patches).toHaveLength(1);
        const [patch] = patches;
        expect(() => structuredClone(patch)).not.toThrow();
        expect(patch!.forwardOps).toHaveLength(1);
        const [op] = patch!.forwardOps;
        expect(op).toMatchObject({
          key: "$props",
          op: "set-key",
          path: PATH,
          value: { tags: ["a", "b"], title: "Regional" },
        });
        expect(op?.op === "set-key" && isReactive(op.value)).toBe(false);

        expect(patch!.redrawPaths).toEqual([PATH]);
        expect(isReactive(patch!.redrawPaths)).toBe(false);
        expect(isReactive(patch!.redrawPaths?.[0])).toBe(false);
        // Its own copy: the frame's message is not what crosses back.
        expect(patch!.redrawPaths?.[0]).not.toBe(path);
        // The release is not an echo: every host draws it, the originating one included.
        expect(patch).not.toHaveProperty("echoPaths");
        expect(canvasPerf.escalations).toBe(0);
      }, true);
    });

    test("a release that transacts with no patch consumer posts no patch at all", async () => {
      /* The redraw rides the transaction's patch, and here nothing turns the transaction into one.
         Nothing was suppressed either, so there is no reconcile to stand in for it. */
      await withStage((tab) => {
        channels[0]!.deliver({ ...commit, value: "Regional" });

        expect(elementChildren(tab.doc.document)[0]!.$props?.title).toBe("Regional");
        expect(postsOfKind(channels[0]!, "patch")).toEqual([]);
      });
    });

    test("a release that transacts nothing after a suppressed commit reconciles, naming the instance to redraw", async () => {
      await withStage(() => {
        const path = [...PATH];
        channels[0]!.deliver({ ...commit, inPlace: true, value: "Regional" });
        expect(postsOfKind(channels[0]!, "patch")).toEqual([]);
        channels[0]!.deliver({ ...commit, path, value: "Regional" });

        const patches = postsOfKind(channels[0]!, "patch");
        expect(patches).toHaveLength(1);
        const [reconcile] = patches;
        expect(() => structuredClone(reconcile)).not.toThrow();
        expect(reconcile!.forwardOps).toEqual([
          {
            key: "$props",
            op: "set-key",
            path: PATH,
            value: { tags: ["a", "b"], title: "Regional" },
          },
        ]);
        expect(reconcile!.redrawPaths).toEqual([PATH]);
        expect(reconcile!.redrawPaths?.[0]).not.toBe(path);
        expect(reconcile).not.toHaveProperty("echoPaths");
      });
    });

    test("a refused in-place commit draws the instance from the document at once, and once", async () => {
      const { resetNotifications, toasts } = await import("../src/services/notify");
      await withStage((tab) => {
        resetNotifications();
        setTransactGate(() => "source-canonical");
        try {
          channels[0]!.deliver({ ...commit, inPlace: true, value: "Typed" });
          // The redraw ends the frame's session, whose release commits the same text again.
          channels[0]!.deliver({ ...commit, value: "Typed" });

          const patches = postsOfKind(channels[0]!, "patch");
          expect(patches).toHaveLength(1);
          const [patch] = patches;
          expect(patch!.forwardOps).toEqual([
            {
              key: "$props",
              op: "set-key",
              path: PATH,
              value: { tags: ["a", "b"], title: "Local" },
            },
          ]);
          expect(patch!.redrawPaths).toEqual([PATH]);
          // Not an echo, or the frame would skip it and leave the typed text on the page.
          expect(patch).not.toHaveProperty("echoPaths");
          expect(toasts.filter((n) => n.message.startsWith("The Code view holds"))).toHaveLength(1);
          expect(elementChildren(tab.doc.document)[0]!.$props?.title).toBe("Local");

          // Once the frame has answered, a later refusal is drawn again.
          channels[0]!.deliver({ gen: 99, kind: "patchComplete" });
          channels[0]!.posts.length = 0;
          channels[0]!.deliver({ ...commit, inPlace: true, value: "Again" });
          expect(postsOfKind(channels[0]!, "patch")).toHaveLength(1);
        } finally {
          setTransactGate(null);
          resetNotifications();
        }
      });
    });

    test("a refused commit on a canvas no patch can reach is answered every time", async () => {
      // With no redraw on its way there is nothing to have answered the next refusal.
      const { resetNotifications, toasts } = await import("../src/services/notify");
      resetWorkspaceWithTab({
        children: [{ $props: { title: "Local" }, tagName: "x-card" }],
        tagName: "div",
      });
      await mountReady();
      channels[0]!.posts.length = 0;
      setTransactGate(() => "source-canonical");
      try {
        for (const value of ["Typed", "Again"]) {
          resetNotifications();
          channels[0]!.deliver({ ...commit, value });
          expect(toasts.filter((n) => n.message.startsWith("The Code view holds"))).toHaveLength(1);
        }
        expect(postsOfKind(channels[0]!, "patch")).toEqual([]);
      } finally {
        setTransactGate(null);
        resetNotifications();
      }
    });

    test("a refused commit on a block of literal markup draws the markup again", async () => {
      resetWorkspaceWithTab({
        children: [{ innerHTML: "Hi <em>there</em>", tagName: "p" }],
        tagName: "div",
      });
      const surface = surfaceForPane(PRIMARY_PANE);
      surface.panels.push(stagePanel({ canvas: await mountReady(), ready: true }));
      channels[0]!.posts.length = 0;
      setTransactGate(() => "source-canonical");
      try {
        channels[0]!.deliver({
          children: ["Typed"],
          gen: 1,
          kind: "editCommit",
          path: ["children", 0],
          textContent: null,
        });
        const patches = postsOfKind(channels[0]!, "patch");
        expect(patches).toHaveLength(1);
        expect(patches[0]!.forwardOps).toEqual([
          { key: "innerHTML", op: "set-key", path: ["children", 0], value: "Hi <em>there</em>" },
        ]);
      } finally {
        setTransactGate(null);
        surface.panels.length = 0;
      }
    });

    test("an ordinary $props edit posts a patch that names nothing to redraw", async () => {
      // The Inspector's edit: the instance takes the write in place (§4.1).
      await withStage((tab) => {
        transactDoc(tab, (t) => {
          mutateUpdateProp(t, PATH, "title", "Regional");
        });

        const patches = postsOfKind(channels[0]!, "patch");
        expect(patches).toHaveLength(1);
        expect(patches[0]!.forwardOps[0]).toMatchObject({
          key: "$props",
          op: "set-key",
          value: { tags: ["a", "b"], title: "Regional" },
        });
        expect(patches[0]).not.toHaveProperty("redrawPaths");
        expect(patches[0]).not.toHaveProperty("echoPaths");
      }, true);
    });

    test("an in-place commit posts its patch as an echo of the instance, naming nothing to redraw", async () => {
      // The idle tick: the caret is still in the marker, so the frame folds the op and draws nothing.
      await withStage((tab) => {
        channels[0]!.deliver({ ...commit, inPlace: true, value: "Regional" });

        expect(elementChildren(tab.doc.document)[0]!.$props?.title).toBe("Regional");
        const patches = postsOfKind(channels[0]!, "patch");
        expect(patches).toHaveLength(1);
        const [patch] = patches;
        expect(() => structuredClone(patch)).not.toThrow();
        expect(patch!.forwardOps[0]).toMatchObject({
          key: "$props",
          op: "set-key",
          path: PATH,
          value: { tags: ["a", "b"], title: "Regional" },
        });
        expect(patch!.echoPaths).toEqual([PATH]);
        expect(patch).not.toHaveProperty("redrawPaths");

        // The suppression does not outlive the commit's handler.
        channels[0]!.posts.length = 0;
        expect(postPatchToHosts(LATER, tab.id)).toBe(1);
        expect(postsOfKind(channels[0]!, "patch")[0]).not.toHaveProperty("echoPaths");
      }, true);
    });

    test("a patch posted after a transacting release names nothing to redraw", async () => {
      // The redraw belongs to the release's own transaction and does not outlive its handler.
      await withStage((tab) => {
        channels[0]!.deliver({ ...commit, value: "Regional" });
        expect(postsOfKind(channels[0]!, "patch")[0]!.redrawPaths).toEqual([PATH]);
        channels[0]!.posts.length = 0;

        transactDoc(tab, (t) => {
          mutateUpdateProp(t, PATH, "title", "National");
        });
        expect(postPatchToHosts(LATER, tab.id)).toBe(1);

        const later = postsOfKind(channels[0]!, "patch");
        expect(later).toHaveLength(2);
        for (const patch of later) {
          expect(patch).not.toHaveProperty("redrawPaths");
        }
      }, true);
    });

    test("a patch posted after a reconciling release names nothing to redraw", async () => {
      await withStage((tab) => {
        channels[0]!.deliver({ ...commit, inPlace: true, value: "Regional" });
        channels[0]!.deliver({ ...commit, value: "Regional" });
        expect(postsOfKind(channels[0]!, "patch")[0]!.redrawPaths).toEqual([PATH]);
        channels[0]!.posts.length = 0;

        expect(postPatchToHosts(LATER, tab.id)).toBe(1);
        const [later] = postsOfKind(channels[0]!, "patch");
        expect(later).toBeDefined();
        expect(later).not.toHaveProperty("redrawPaths");
      });
    });

    test("a release that transacts nothing, with no suppressed commit behind it, posts none", async () => {
      // Click into a slot and leave: nothing was typed, so there is nothing to make good.
      await withStage((tab) => {
        channels[0]!.deliver({ ...commit, value: "Local" });

        expect(elementChildren(tab.doc.document)[0]!.$props?.title).toBe("Local");
        expect(postsOfKind(channels[0]!, "patch")).toEqual([]);
      });
    });

    test("a suppressed commit is forgotten once its release has run", async () => {
      // The pending path is cleared by the release, so a later no-op release reconciles nothing.
      await withStage(() => {
        channels[0]!.deliver({ ...commit, inPlace: true, value: "Regional" });
        channels[0]!.deliver({ ...commit, value: "Regional" });
        expect(postsOfKind(channels[0]!, "patch")).toHaveLength(1);

        channels[0]!.posts.length = 0;
        channels[0]!.deliver({ ...commit, value: "Regional" });
        expect(postsOfKind(channels[0]!, "patch")).toEqual([]);
      });
    });
  });

  describe("clicking from one prop slot to another in the same instance", () => {
    /* The first slot's release rebuilds the WHOLE instance: its own patch names the instance in
       `redrawPaths` when it transacts, and the reconcile does when it follows a suppressed in-place
       commit (either way a `replaceSubtree`). The frame has already adopted a marker inside the
       subtree about to be replaced, so the session it just opened is dead on arrival — the click
       did nothing and the user had to click again. The host defers a re-entry so it survives. */
    async function twoSlots(secondPath: (string | number)[], value = "Regional") {
      resetWorkspaceWithTab({
        children: [{ $props: { subtitle: "S", title: "Local" }, tagName: "x-card" }],
        tagName: "div",
      });
      await mountReady();
      channels[0]!.deliver({ kind: "editCommitProp", path: ["children", 0], prop: "title", value });
      channels[0]!.posts.length = 0;
      channels[0]!.deliver({ kind: "editStart", path: secondPath, prop: "subtitle" });
      return channels[0]!;
    }

    test("the second session is re-entered after the rebuild", async () => {
      const ch = await twoSlots(["children", 0]);
      // The deferral drains when the host acks a render at or past the gen it recorded.
      ch.deliver({ gen: 99, kind: "renderComplete" });
      const enter = ch.posts.find(ofKind("enterEdit"));
      expect(enter).toMatchObject({ path: ["children", 0], prop: "subtitle" });
    });

    test("the second session is re-entered after a release that only reconciled", async () => {
      /* The idle tick committed in place and the release posted the same string: nothing
         transacts, but the reconcile rebuilds the instance all the same. */
      resetWorkspaceWithTab({
        children: [{ $props: { subtitle: "S", title: "Local" }, tagName: "x-card" }],
        tagName: "div",
      });
      await mountReady();
      const ch = channels[0]!;
      const first = { kind: "editCommitProp" as const, path: ["children", 0], prop: "title" };
      ch.deliver({ ...first, inPlace: true, value: "Regional" });
      ch.deliver({ ...first, value: "Regional" });
      ch.posts.length = 0;
      ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });
      ch.deliver({ gen: 99, kind: "renderComplete" });
      expect(ch.posts.find(ofKind("enterEdit"))).toMatchObject({
        path: ["children", 0],
        prop: "subtitle",
      });
    });

    test("a slot in a DIFFERENT instance is left alone — that rebuild does not touch it", async () => {
      // Deferring there would re-enter a session the patch never disturbed, stealing the caret.
      const ch = await twoSlots(["children", 1]);
      ch.deliver({ gen: 99, kind: "renderComplete" });
      expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
    });

    test("a release that neither transacted nor reconciled defers nothing — there is no rebuild to survive", async () => {
      // Unchanged text commits nothing (see #182) and nothing was suppressed, so the instance is
      // Never replaced.
      const ch = await twoSlots(["children", 0], "Local");
      ch.deliver({ gen: 99, kind: "renderComplete" });
      expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
    });

    describe("once a frame has drawn the rebuild, it is over", () => {
      /* The `editStart` of a back-to-back click arrives BEFORE the rebuild's ack, so an ack that
         finds the flag still standing proves nobody clicked into the instance. Left standing, it
         matched the next visit to that instance however much later, and the re-entry it deferred
         restarted a session the author was typing in. */
      const first = { kind: "editCommitProp" as const, path: ["children", 0], prop: "title" };

      async function mountCard() {
        resetWorkspaceWithTab({
          children: [{ $props: { subtitle: "S", title: "Local" }, tagName: "x-card" }],
          tagName: "div",
        });
        await mountReady();
        return channels[0]!;
      }

      test("a reconciling release acked on its own does not re-enter a later visit", async () => {
        const ch = await mountCard();
        ch.deliver({ ...first, inPlace: true, value: "Regional" });
        ch.deliver({ ...first, value: "Regional" });
        // The reconcile's own ack, with no `editStart` between the release and it.
        ch.deliver({ gen: 99, kind: "patchComplete" });
        ch.posts.length = 0;

        // Much later the author clicks into another slot of the same instance and pauses.
        ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });
        ch.deliver({ gen: 100, kind: "patchComplete" });

        expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
        expect(getEditSnapshot()).toMatchObject({ editing: true, editingProp: "subtitle" });
        ch.deliver({ kind: "editEnd" });
      });

      test("a transacting release acked on its own does not re-enter a later visit", async () => {
        const ch = await mountCard();
        ch.deliver({ ...first, value: "Regional" });
        // The release transacted, so its own patch is what rebuilds the instance: this is its ack.
        expect(elementChildren(activeTab.value!.doc.document)[0]!.$props?.title).toBe("Regional");
        ch.deliver({ gen: 99, kind: "patchComplete" });
        ch.posts.length = 0;

        ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });
        ch.deliver({ gen: 100, kind: "patchComplete" });

        expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
        expect(getEditSnapshot()).toMatchObject({ editing: true, editingProp: "subtitle" });
        ch.deliver({ kind: "editEnd" });
      });

      test("a full render's ack ends the rebuild as a patch's does", async () => {
        const ch = await mountCard();
        ch.deliver({ ...first, value: "Regional" });
        ch.deliver({ gen: 99, kind: "renderComplete" });
        ch.posts.length = 0;

        ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });
        ch.deliver({ gen: 100, kind: "patchComplete" });

        expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
        ch.deliver({ kind: "editEnd" });
      });

      test("a second slot clicked BEFORE the ack is still re-entered by it", async () => {
        const ch = await mountCard();
        ch.deliver({ ...first, value: "Regional" });
        ch.posts.length = 0;
        ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });
        // Nothing is posted until the frame has drawn the rebuild the session has to survive.
        expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();

        ch.deliver({ gen: 99, kind: "patchComplete" });

        const entered = ch.posts.filter(ofKind("enterEdit"));
        expect(entered).toHaveLength(1);
        expect(entered[0]).toMatchObject({ path: ["children", 0], prop: "subtitle" });

        // The deferral was spent on that ack: a later one re-enters nothing.
        ch.posts.length = 0;
        ch.deliver({ gen: 100, kind: "patchComplete" });
        expect(ch.posts.find(ofKind("enterEdit"))).toBeUndefined();
        ch.deliver({ kind: "editEnd" });
      });

      test("a second slot clicked before the ack of a reconciling release is re-entered by it", async () => {
        const ch = await mountCard();
        ch.deliver({ ...first, inPlace: true, value: "Regional" });
        ch.deliver({ ...first, value: "Regional" });
        ch.posts.length = 0;
        ch.deliver({ kind: "editStart", path: ["children", 0], prop: "subtitle" });

        ch.deliver({ gen: 99, kind: "patchComplete" });

        const entered = ch.posts.filter(ofKind("enterEdit"));
        expect(entered).toHaveLength(1);
        expect(entered[0]).toMatchObject({ path: ["children", 0], prop: "subtitle" });
        ch.deliver({ kind: "editEnd" });
      });
    });
  });

  test("editCommitProp routes to the ORIGINATING tab when it races a tab switch", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    resetWorkspaceWithTab({
      children: [{ $props: { title: "A title" }, tagName: "x-card" }],
      tagName: "div",
    });
    const tabA = activeTab.value!;
    const canvasEl = await mountReady();
    // Switch to tab B; the host re-mounts for B but the iframe has NOT acked — the in-flight
    // Prop commit still belongs to tab A's session (FIFO drains it before renderComplete(2)).
    const tabB = openTab({
      document: { children: [{ $props: { title: "B title" }, tagName: "x-card" }], tagName: "div" },
      id: "tab-b-prop",
    });
    await mountIframeCanvas(2, {}, canvasEl, null, tabB.id);
    channels[0]!.deliver({
      kind: "editCommitProp",
      path: ["children", 0],
      prop: "title",
      value: "A edited",
    });
    const propOf = (t: typeof tabA) => elementChildren(t.doc.document)[0]!.$props?.title;
    expect(propOf(tabA)).toBe("A edited");
    expect(propOf(tabB)).toBe("B title");
  });

  test("editStart carries the prop into getEditSnapshot; editEnd clears it", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0], prop: "title" });
    expect(getEditSnapshot()).toMatchObject({ editing: true, editingProp: "title" });
    channels[0]!.deliver({ kind: "editEnd" });
    expect(getEditSnapshot()).toMatchObject({ editing: false, editingProp: null });
  });
});

// ─── Format-toolbar bridge: editing state + snapshot + applyFormat (Phase 4b-2) ──

describe("iframe canvas format-toolbar bridge", () => {
  let refreshCount = 0;

  beforeEach(() => {
    resetWorkspaceWithTab();
    refreshCount = 0;
    setToolbarRefresh(() => {
      refreshCount += 1;
    });
  });

  /** End any active edit session so module-global `activeEditHost` starts clean per test. */
  function endActiveSession() {
    // An editEnd delivered to a channel with no session is a no-op, so this needs no guard.
    for (const ch of channels) {
      ch.deliver({ kind: "editEnd" });
    }
  }

  test("editStart sets editing, makes the active host, and calls the refresh spy", async () => {
    await mountReady();
    expect(getEditSnapshot().editing).toBe(false);

    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    expect(getEditSnapshot().editing).toBe(true);
    expect(getEditSnapshot().editing).toBe(true);
    expect(refreshCount).toBeGreaterThan(0);
    endActiveSession();
  });

  test("selectionChanged stores the snapshot and drops a stale (<= seq) one", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });

    channels[0]!.deliver({
      activeTags: ["strong"],
      collapsed: false,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: { height: 10, width: 20, x: 1, y: 2 },
      seq: 2,
    });
    expect(getEditSnapshot().snapshot?.activeTags).toEqual(["strong"]);

    // A stale (lower seq) snapshot is ignored.
    channels[0]!.deliver({
      activeTags: ["em"],
      collapsed: false,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: null,
      seq: 1,
    });
    expect(getEditSnapshot().snapshot?.activeTags).toEqual(["strong"]);
    endActiveSession();
  });

  test("editEnd clears editing and the active host; a superseded editEnd is ignored", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    expect(getEditSnapshot().editing).toBe(true);

    channels[0]!.deliver({ kind: "editEnd" });
    expect(getEditSnapshot().editing).toBe(false);
    expect(getEditSnapshot().editing).toBe(false);

    // A second (superseded) editEnd is a no-op (does not throw, stays cleared).
    refreshCount = 0;
    channels[0]!.deliver({ kind: "editEnd" });
    expect(refreshCount).toBe(0);
  });

  test("postApplyFormat posts an applyFormat intent to the active edit host", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    channels[0]!.posts.length = 0;

    postApplyFormat({ command: "bold" });
    expect(channels[0]!.posts).toContainEqual({ intent: { command: "bold" }, kind: "applyFormat" });
    endActiveSession();
  });

  test("postApplyFormat is a no-op when no session is active", async () => {
    await mountReady();
    channels[0]!.posts.length = 0;
    postApplyFormat({ command: "bold" });
    expect(channels[0]!.posts.some((p) => p.kind === "applyFormat")).toBe(false);
  });

  test("getEditBarAnchorRect falls back to the caret snapshot rect (+ iframe offset) with no element rect", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 800 });

    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    channels[0]!.deliver({
      activeTags: [],
      collapsed: false,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: { height: 12, width: 30, x: 7, y: 8 },
      seq: 1,
    });

    expect(getEditBarAnchorRect()).toEqual({ height: 12, left: 107, top: 58, width: 30 });
    endActiveSession();
  });

  test("pointerAnchor holds the hovered node: where it is now, and where it went", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 800 });
    // Nothing hovered, nothing to hold.
    expect(pointerAnchor(canvasEl)).toBeNull();

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 10, width: 20, x: 5, y: 30 } },
      kind: "hover",
    });
    const anchor = pointerAnchor(canvasEl)!;
    expect(anchor.top).toBe(80);

    const settled = anchor.settle();
    const measure = channels[0]!.posts.findLast(ofKind("measure"))!;
    expect(measure.paths).toEqual([["children", 0]]);
    // The zoom reflowed the frame: the node now sits 40 px lower.
    channels[0]!.deliver({
      hits: [{ path: ["children", 0], rect: { height: 10, width: 20, x: 5, y: 70 } }],
      kind: "geometry",
      reqId: measure.reqId,
    });
    expect(await settled).toBe(120);
  });

  test("editInput marks the host's tab dirty ahead of the commit", async () => {
    await mountReady();
    const tab = activeTab.value!;
    tab.doc.dirty = false;
    channels[0]!.deliver({ kind: "editInput" });
    expect(tab.doc.dirty).toBe(true);
  });

  test("getEditBarAnchorRect returns null with no active edit host", async () => {
    await mountReady();
    expect(getEditBarAnchorRect()).toBeNull();
  });

  test("getEditBarAnchorRect anchors to the selected element, not the caret, while editing", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 200, top: 60, width: 800 });

    // A hit stores lastSelectionRect (overlay-local) on the host.
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 14, width: 40, x: 5, y: 9 } },
      kind: "hit",
    });
    // Editing with the caret on a later line: the bar still rests on the element's box.
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    channels[0]!.deliver({
      activeTags: [],
      collapsed: true,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: { height: 10, width: 2, x: 30, y: 40 },
      seq: 1,
    });

    expect(getEditBarAnchorRect()).toEqual({ height: 14, left: 205, top: 69, width: 40 });
    endActiveSession();
  });

  test("getEditBarAnchorRect positions from the active panel's selection rect when NOT editing", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 200, top: 60, width: 800 });
    // The structural bar (badge/move/convert) must position on a plain selection with no edit
    // Session: register the panel so the host resolves via getActivePanel, deliver a hit (no
    // EditStart), and confirm the anchor comes from the host's lastSelectionRect + iframe offset.
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: "base" }));
    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 14, width: 40, x: 5, y: 9 } },
      kind: "hit",
    });

    expect(getEditSnapshot().editing).toBe(false);
    expect(getEditBarAnchorRect()).toEqual({ height: 14, left: 205, top: 69, width: 40 });
    canvasPanels.length = 0;
  });

  test("multi-panel: editStart on host B (not the active-media A) reflects B everywhere", async () => {
    const canvasA = await mountReady();
    const chA = channels[0]!;
    const canvasB = document.createElement("div");
    document.body.append(canvasB);
    await mountIframeCanvas(1, {}, canvasB);
    const chB = channels[1]!;
    chB.deliver({ kind: "ready" });

    // A starts editing, then B takes over.
    chA.deliver({ kind: "editStart", path: ["children", 0] });
    chB.deliver({ kind: "editStart", path: ["children", 1] });

    expect(getEditSnapshot().editing).toBe(true);

    chB.posts.length = 0;
    postApplyFormat({ command: "italic" });
    // The intent goes to B (the active edit host), not A.
    expect(chB.posts).toContainEqual({ intent: { command: "italic" }, kind: "applyFormat" });
    expect(chA.posts.some((p) => p.kind === "applyFormat")).toBe(false);

    canvasA.remove();
    canvasB.remove();
    endActiveSession();
  });
});

describe("cross-frame drag session (Phase 4c)", () => {
  beforeEach(() => {
    resetWorkspaceWithTab({
      children: [{ tagName: "p", textContent: "a" }],
      tagName: "div",
    });
  });

  /** Mount + ready a host and record the render gen via renderComplete. */
  async function readyHostAt(gen: number): Promise<{ canvasEl: HTMLElement; host: HostState }> {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ gen, kind: "renderComplete" });
    const host = hostOf(canvasEl);
    return { canvasEl, host };
  }

  test("beginDragSession bumps the seq, retains data, and posts dragStart with the host gen", async () => {
    const { host } = await readyHostAt(4);
    channels[0]!.posts.length = 0;
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    expect(seq).toBe(currentDragSession());
    expect(channels[0]!.posts).toContainEqual({
      dragSeq: seq,
      gen: 4,
      kind: "dragStart",
      src: { type: "block" },
    });
    endDragSession(seq);
  });

  test("posts a structured-cloneable dragStart even when src.path is a reactive proxy", async () => {
    // The ⠿ handle fed the LIVE selection (a Vue reactive proxy array) into the drag source; the
    // Real postMessage structured-clones the message and threw DataCloneError, killing the whole
    // Handle drag before the iframe ever saw a dragStart. Test channels pass by reference, so
    // Assert cloneability explicitly at the wire.
    const { host } = await readyHostAt(4);
    channels[0]!.posts.length = 0;
    const proxyPath = reactive<(string | number)[]>(["children", 2]);
    const seq = beginDragSession(
      host,
      { path: proxyPath, type: "tree-node" },
      { path: proxyPath, type: "tree-node" },
    );
    const msg = channels[0]!.posts.find(ofKind("dragStart"));
    // The wire src survives the same clone the real channel performs, and carries the plain path.
    expect(() => structuredClone(msg)).not.toThrow();
    expect(msg?.src).toMatchObject({ path: ["children", 2] });
    endDragSession(seq);
  });

  test("dropResult applies the drop through applyDropInstruction with the retained source data", async () => {
    const { host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    // Fresh, non-stale dropResult: reorder-below child 0 → insert at index 1.
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    const doc = activeTab.value!.doc.document;
    const kids = elementChildren(doc);
    expect(kids.length).toBe(2);
    expect(kids[1]!.tagName).toBe("hr");
  });

  test("dropResult with a stale dragSeq is dropped (no mutation)", async () => {
    const { host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    channels[0]!.deliver({
      dragSeq: seq + 99,
      gen: 4,
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(1);
    endDragSession(seq);
  });

  test("dropResult with a stale gen is dropped (no mutation)", async () => {
    const { host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 3, // != host.lastRenderedGen (4)
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(1);
    endDragSession(seq);
  });

  test("a null-instruction dropResult is a no-op and releases the retained data", async () => {
    const { host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      instruction: null,
      kind: "dropResult",
      targetPath: null,
    });
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(1);
  });

  test("dragOver (matching seq+gen) is accepted; a stale one is ignored — neither throws", async () => {
    const { host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    // No assertion on drawing this slice; just exercise both stale-gates without throwing.
    channels[0]!.deliver({ dragSeq: seq, gen: 4, kind: "dragOver", preview: null });
    channels[0]!.deliver({ dragSeq: seq, gen: 3, kind: "dragOver", preview: null });
    channels[0]!.deliver({ dragSeq: seq + 1, gen: 4, kind: "dragOver", preview: null });
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(1);
    endDragSession(seq);
  });

  test("liveDragHostAt resolves the host whose iframe rect contains the cursor", async () => {
    const { canvasEl, host } = await readyHostAt(1);
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 100, left: 200, top: 50, width: 300 });
    expect(liveDragHostAt({ x: 250, y: 80 })).toBe(host);
    expect(liveDragHostAt({ x: 10, y: 10 })).toBeNull();
  });

  test("hostDragGeometry derives the EMPIRICAL scale from rect.width / iframe.clientWidth", async () => {
    const { canvasEl } = await readyHostAt(1);
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 240, left: 10, top: 20, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });
    const host = hostOf(canvasEl);
    const geo = hostDragGeometry(host);
    expect(geo.scale).toBe(2); // 600 / 300
    expect(geo.rect.left).toBe(10);
    expect(geo.rect.top).toBe(20);
  });

  test("postDragMessage forwards to the host channel", async () => {
    const { host } = await readyHostAt(1);
    channels[0]!.posts.length = 0;
    postDragMessage(host, { cursor: { x: 1, y: 2 }, dragSeq: 1, kind: "dragMove" });
    expect(channels[0]!.posts).toContainEqual({
      cursor: { x: 1, y: 2 },
      dragSeq: 1,
      kind: "dragMove",
    });
  });

  /** The host's overlay drop-indicator box (Phase 4c). */
  const indicator = (canvasEl: HTMLElement) => partOf(canvasEl, ".canvas-drop-indicator");

  test("dragOver with a preview draws the indicator at scale=1 (no double-scale)", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const seq = beginDragSession(host, { type: "block" }, { fragment: {}, type: "block" });
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: {
        edge: "top",
        instruction: "reorder-above",
        referenceRect: { height: 30, width: 120, x: 10, y: 40 },
        targetPath: ["children", 0],
      },
    });
    const box = indicator(canvasEl);
    expect(box.style.display).toBe("block");
    // The canvasRectToParent scale=1 map is straight through (D-2): top is the rect y, not y*zoom.
    expect(box.style.top).toBe("40px");
    expect(box.style.left).toBe("10px");
    expect(box.className).toContain("line");
    endDragSession(seq);
  });

  test("dragOver with a null preview hides the indicator", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const seq = beginDragSession(host, { type: "block" }, { fragment: {}, type: "block" });
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: {
        edge: "inside",
        instruction: "make-child",
        referenceRect: { height: 30, width: 120, x: 10, y: 40 },
        targetPath: ["children", 0],
      },
    });
    channels[0]!.deliver({ dragSeq: seq, gen: 4, kind: "dragOver", preview: null });
    expect(indicator(canvasEl).style.display).toBe("none");
    endDragSession(seq);
  });

  test("dropResult clears the indicator after applying", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
    );
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: {
        edge: "top",
        instruction: "reorder-above",
        referenceRect: { height: 30, width: 120, x: 10, y: 40 },
        targetPath: ["children", 0],
      },
    });
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    expect(indicator(canvasEl).style.display).toBe("none");
  });

  test("dragEnd (iframe-originated cancel) clears the indicator + releases the retained data", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const seq = beginDragSession(
      host,
      { path: ["children", 0], type: "tree-node" },
      { path: ["children", 0], type: "tree-node" },
    );
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: {
        edge: "inside",
        instruction: "make-child",
        referenceRect: { height: 30, width: 120, x: 10, y: 40 },
        targetPath: ["children", 0],
      },
    });
    channels[0]!.deliver({ dragSeq: seq, kind: "dragEnd" });
    expect(indicator(canvasEl).style.display).toBe("none");
    // The retained data was released — a late non-stale dropResult applies nothing.
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(1);
  });

  test("adoptDragSession sets the seq + retains data so a matching dropResult applies", async () => {
    const { host } = await readyHostAt(4);
    // Adopt an iframe-driven session at seq 77 (no dragStart posted), then a matching dropResult.
    // Use a block fragment so the drop INSERTS (a tree-node move of a node below itself is a no-op).
    const seq = adoptDragSession(
      host,
      { type: "block" },
      { fragment: { tagName: "hr" }, type: "block" },
      77,
    );
    expect(seq).toBe(77);
    expect(currentDragSession()).toBe(77);
    channels[0]!.deliver({
      dragSeq: 77,
      gen: 4,
      instruction: "reorder-below",
      kind: "dropResult",
      targetPath: ["children", 0],
    });
    // The retained (adopted) source data drove the insert — the dropResult applied.
    expect(elementChildren(activeTab.value!.doc.document).length).toBe(2);
  });

  test("flow-3 dragOver WITH a cursor moves the ghost to the forward-converted position", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const iframe = canvasEl.querySelector("iframe")!;
    // Scale = rect.width / clientWidth = 600 / 300 = 2; rect left/top = 10/20.
    stubRect(iframe, { height: 240, left: 10, top: 20, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });

    const seq = adoptDragSession(
      host,
      { path: ["children", 0], type: "tree-node" },
      { path: ["children", 0], type: "tree-node" },
      88,
    );
    // Show the ghost so moveDragGhost (no-op while hidden) actually positions it.
    setDragGhost("p", 0, 0);
    channels[0]!.deliver({
      cursor: { x: 100, y: 50 },
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: null,
    });
    const ghost = partOf(document, ".jx-drag-ghost");
    // Forward-convert iframe→parent: x*scale+left = 100*2+10 = 210; y*scale+top = 50*2+20 = 120.
    expect(ghost.style.left).toBe("210px");
    expect(ghost.style.top).toBe("120px");
    clearDragGhost();
    endDragSession(seq);
  });

  test("shieldCanvasesForDrag lets the pointer through each canvas until restored", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const { restore, surfaces } = shieldCanvasesForDrag();
    expect(surfaces).toContain(canvasEl);
    expect(host.iframe.style.pointerEvents).toBe("none");
    /* WebKit sends a drag nothing over a cross-origin frame, so the surface is marked for the
       stylesheet's cover too. */
    expect(canvasEl.dataset.jxDragShield).toBe("");
    restore();
    expect(host.iframe.style.pointerEvents).toBe("");
    expect(canvasEl.dataset.jxDragShield).toBeUndefined();
  });

  /* Happy DOM does not hit-test, so the rule that makes the mark cover the frame is read from the
     sheet. Without it the mark does nothing and WebKit drags reach nothing. */
  test("the shield's mark has a cover over the frame in the stylesheet", async () => {
    const css = await Bun.file(new URL("../styles/canvas.css", import.meta.url)).text();
    expect(css).toMatch(
      /\[data-jx-drag-shield\]::after\s*\{[^}]*position: absolute;[^}]*inset: 0;/,
    );
  });

  test("clearDropIndicator hides the host's indicator", async () => {
    const { canvasEl, host } = await readyHostAt(4);
    const seq = beginDragSession(host, { type: "block" }, { fragment: {}, type: "block" });
    channels[0]!.deliver({
      dragSeq: seq,
      gen: 4,
      kind: "dragOver",
      preview: {
        edge: "inside",
        instruction: "make-child",
        referenceRect: { height: 30, width: 120, x: 10, y: 40 },
        targetPath: ["children", 0],
      },
    });
    clearDropIndicator(host);
    expect(indicator(canvasEl).style.display).toBe("none");
    endDragSession(seq);
  });
});

// ─── Cross-origin insertion "+" affordance ──────────────────────────────────────

describe("iframe canvas insertion '+' affordance", () => {
  beforeEach(() => {
    resetWorkspaceWithTab({
      children: [{ tagName: "p", textContent: "a" }],
      tagName: "div",
    });
    // Reset the injected handler so a leak from one test never fires in another.
    setInsertZoneClickHandler(() => {});
  });

  /** The host's overlay insertion "+" button. */
  const plus = (canvasEl: HTMLElement) => partOf(canvasEl, ".insertion-helper");

  const topZone: InsertZone = {
    edge: "top",
    index: 1,
    insertParentPath: ["children", 0],
    rect: { height: 0, width: 300, x: 10, y: 200 },
  };

  test("an insertZones post draws the '+' at scale=1, centered on the anchor box", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    const btn = plus(canvasEl);
    expect(btn.style.display).toBe("grid");
    expect(btn.classList.contains("visible")).toBe(true);
    expect(btn.dataset.edge).toBe("top");
    // CanvasRectToParent at scale=1 is straight-through (D-2); center = x + width/2 = 10 + 150 = 160.
    expect(btn.style.left).toBe("160px");
    expect(btn.style.top).toBe("200px");
  });

  test("a null/empty zones post keeps the '+' (grace timer) rather than hiding immediately", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    expect(plus(canvasEl).style.display).toBe("grid");
    // The cursor crossed mid-element on its way to the button — the "+" must NOT vanish at once.
    channels[0]!.deliver({ kind: "insertZones", zones: null });
    expect(plus(canvasEl).style.display).toBe("grid");
  });

  test("clicking the '+' runs the injected handler with the button + captured zone", async () => {
    const canvasEl = await mountReady();
    const seen: { btn: HTMLElement; zone: InsertZone }[] = [];
    setInsertZoneClickHandler((btn, zone) => seen.push({ btn, zone }));
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });

    plus(canvasEl).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.btn).toBe(plus(canvasEl));
    expect(seen[0]!.zone).toEqual(topZone);
  });

  test("clicking the '+' with no captured zone is a no-op (does not call the handler)", async () => {
    const canvasEl = await mountReady();
    let calls = 0;
    setInsertZoneClickHandler(() => {
      calls += 1;
    });
    // No insertZones delivered → insertZone is null → click bails before the handler.
    plus(canvasEl).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(calls).toBe(0);
  });

  test("renderComplete clears the '+' (its anchored rect/path is now stale)", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    expect(plus(canvasEl).style.display).toBe("grid");
    channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
    expect(plus(canvasEl).style.display).toBe("none");
  });

  test("patchComplete also clears the '+'", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    channels[0]!.deliver({ gen: 1, kind: "patchComplete" });
    expect(plus(canvasEl).style.display).toBe("none");
  });

  /** Wait past the grace timer (plus slack) so a pending hide has definitely run — or been skipped. */
  const pastGrace = () =>
    new Promise((resolve) => {
      setTimeout(resolve, INSERT_HIDE_DELAY + 80);
    });

  test("a null zones post while the cursor sits ON the '+' never hides it", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    const btn = plus(canvasEl);

    // Real ordering (verified in Chrome): the cursor reaching the button fires its mouseenter
    // Synchronously, and only THEN does the iframe's leave-driven `null` arrive over the async
    // Bridge — so a cancel-on-mouseenter alone gets re-armed and yanks the "+" mid-click.
    btn.dispatchEvent(new MouseEvent("mouseenter"));
    channels[0]!.deliver({ kind: "insertZones", zones: null });
    await pastGrace();

    expect(btn.style.display).toBe("grid");
    expect(btn.classList.contains("visible")).toBe(true);
  });

  test("the '+' still hides once the cursor moves off it", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    const btn = plus(canvasEl);
    btn.dispatchEvent(new MouseEvent("mouseenter"));
    channels[0]!.deliver({ kind: "insertZones", zones: null });

    btn.dispatchEvent(new MouseEvent("mouseleave"));
    await pastGrace();
    expect(btn.style.display).toBe("none");
    expect(btn.classList.contains("visible")).toBe(false);
  });

  test("a null zones post with the cursor elsewhere hides the '+' after the grace delay", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    channels[0]!.deliver({ kind: "insertZones", zones: null });
    expect(plus(canvasEl).style.display).toBe("grid");
    await pastGrace();
    expect(plus(canvasEl).style.display).toBe("none");
  });

  describe("the '+' is frozen while its menu is open", () => {
    const otherZone: InsertZone = {
      edge: "bottom",
      index: 5,
      insertParentPath: ["children", 3],
      rect: { height: 0, width: 200, x: 40, y: 480 },
    };
    let release: () => void = () => {};
    let dismissals = 0;

    /** Mount, hover a zone and click its "+", leaving the menu "open" (the handler is a stub). */
    const openMenu = async () => {
      const canvasEl = await mountReady();
      setInsertZoneClickHandler((_btn, _zone, done) => {
        release = done;
      });
      setCanvasSlashHandler({
        dismiss: () => {
          dismissals += 1;
          release();
        },
        nav: () => {},
        show: () => {},
      });
      channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
      plus(canvasEl).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return canvasEl;
    };

    beforeEach(() => {
      dismissals = 0;
      release = () => {};
    });

    test("another hovered node's zone does not move the button", async () => {
      const canvasEl = await openMenu();
      const btn = plus(canvasEl);
      const { left, top } = btn.style;
      channels[0]!.deliver({ kind: "insertZones", zones: [otherZone] });
      expect(btn.style.left).toBe(left);
      expect(btn.style.top).toBe(top);
      expect(btn.dataset.edge).toBe("top");
    });

    test("a null zone and the cursor leaving the button never hide it", async () => {
      const canvasEl = await openMenu();
      const btn = plus(canvasEl);
      btn.dispatchEvent(new MouseEvent("mouseenter"));
      channels[0]!.deliver({ kind: "insertZones", zones: null });
      btn.dispatchEvent(new MouseEvent("mouseleave"));
      await pastGrace();
      expect(btn.style.display).toBe("grid");
      expect(dismissals).toBe(0);
    });

    test("a grace timer armed before the click cannot hide it afterwards", async () => {
      const canvasEl = await mountReady();
      setInsertZoneClickHandler((_btn, _zone, done) => {
        release = done;
      });
      channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
      channels[0]!.deliver({ kind: "insertZones", zones: null }); // Arms the grace timer.
      plus(canvasEl).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await pastGrace();
      expect(plus(canvasEl).style.display).toBe("grid");
    });

    test("a second click on the '+' does not open a second menu", async () => {
      const canvasEl = await openMenu();
      let calls = 0;
      setInsertZoneClickHandler(() => {
        calls += 1;
      });
      plus(canvasEl).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(calls).toBe(0);
    });

    test("dismissing the menu with the pointer elsewhere hides the '+' it left drawn", async () => {
      const canvasEl = await openMenu();
      const btn = plus(canvasEl);
      // The pointer left for the sidebar while the menu was open: nothing further is posted.
      channels[0]!.deliver({ kind: "insertZones", zones: null });
      await pastGrace();
      expect(btn.style.display).toBe("grid");
      release();
      await pastGrace();
      expect(btn.style.display).toBe("none");
    });

    test("dismissing the menu with the pointer still on the '+' leaves it drawn", async () => {
      const canvasEl = await openMenu();
      const btn = plus(canvasEl);
      btn.dispatchEvent(new MouseEvent("mouseenter"));
      release();
      await pastGrace();
      expect(btn.style.display).toBe("grid");
    });

    test("once the menu closes the '+' follows the pointer and hides again", async () => {
      const canvasEl = await openMenu();
      const btn = plus(canvasEl);
      release();
      channels[0]!.deliver({ kind: "insertZones", zones: [otherZone] });
      expect(btn.dataset.edge).toBe("bottom");
      channels[0]!.deliver({ kind: "insertZones", zones: null });
      await pastGrace();
      expect(btn.style.display).toBe("none");
    });

    const wheel: IframeToParent = {
      ctrlKey: false,
      deltaX: 0,
      deltaY: 1,
      kind: "forwardWheel",
      metaKey: false,
      shiftKey: false,
      x: 1,
      y: 1,
    };
    const box = { height: 1, width: 1, x: 0, y: 0 };
    const closers: [string, IframeToParent][] = [
      ["a render", { gen: 1, kind: "renderComplete" }],
      ["a patch", { gen: 1, kind: "patchComplete" }],
      ["a press in the frame", { kind: "paneFocus" }],
      ["a wheel (scroll, pan, zoom)", wheel],
      ["a right-click", { kind: "contextMenu", path: null, x: 1, y: 1 }],
      ["a canvas hit", { hit: { path: ["children", 0], rect: box }, kind: "hit" }],
      [
        "a layout hit",
        {
          hit: {
            className: "",
            layoutFile: "l.json",
            layoutPath: [],
            rect: box,
            tagName: "header",
          },
          kind: "layoutHit",
        },
      ],
    ];
    test.each(closers)("%s closes the menu and unfreezes the '+'", async (_name, message) => {
      const canvasEl = await openMenu();
      channels[0]!.deliver(message);
      expect(dismissals).toBe(1);
      if (message.kind === "renderComplete" || message.kind === "patchComplete") {
        expect(plus(canvasEl).style.display).toBe("none");
      }
      // Unfrozen: the next hovered node's zone is drawn again.
      channels[0]!.deliver({ kind: "insertZones", zones: [otherZone] });
      expect(plus(canvasEl).dataset.edge).toBe("bottom");
    });

    test("those messages leave a '/' menu alone when no '+' menu is open", async () => {
      await mountReady();
      let dismissed = 0;
      setCanvasSlashHandler({
        dismiss: () => {
          dismissed += 1;
        },
        nav: () => {},
        show: () => {},
      });
      channels[0]!.deliver(wheel);
      channels[0]!.deliver({ kind: "paneFocus" });
      expect(dismissed).toBe(0);
    });
  });

  test("a fresh insertZones post after a clear re-shows the '+' (cancels any pending hide)", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "insertZones", zones: [topZone] });
    channels[0]!.deliver({ kind: "insertZones", zones: null }); // Arms the grace timer.
    // A new zone immediately re-shows and cancels the pending hide.
    channels[0]!.deliver({
      kind: "insertZones",
      zones: [{ ...topZone, edge: "bottom", index: 2 }],
    });
    const btn = plus(canvasEl);
    expect(btn.style.display).toBe("grid");
    expect(btn.dataset.edge).toBe("bottom");
  });
});

// ─── Host viewport plumbing: contentHeight + forwardWheel + catcher neutralize ──

describe("iframe canvas host viewport plumbing", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("contentHeight sizes the host iframe element to the document height; a page keeps the 480px floor", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    channels[0]!.deliver({ fragment: false, height: 1234, kind: "contentHeight" });
    expect(iframe.style.height).toBe("1234px");
    // A page keeps the pre-measurement floor (empty/short pages stay a usable canvas).
    expect(iframe.style.minHeight).toBe("480px");
  });

  test("contentHeight drops the 480px floor for a component definition (fragment) so it hugs content", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    // The iframe mounts with the pre-measurement floor in its cssText.
    expect(iframe.style.minHeight).toBe("480px");
    channels[0]!.deliver({ fragment: true, height: 300, kind: "contentHeight" });
    expect(iframe.style.height).toBe("300px");
    expect(iframe.style.minHeight).toBe("0px");
  });

  test("contentHeight pins the viewport to the SCALED height under edit-mode content zoom", async () => {
    const canvasEl = await mountReady();
    const viewport = canvasEl.parentElement!;
    const iframe = canvasEl.querySelector("iframe")!;
    // The counter-scale applyEditZoom writes on the canvas element; the resolved iframe height is
    // Read back via offsetHeight (happy-dom performs no layout, so define it).
    canvasEl.style.transform = "scale(2)";
    Object.defineProperty(iframe, "offsetHeight", { configurable: true, value: 900 });

    channels[0]!.deliver({ fragment: false, height: 900, kind: "contentHeight" });
    expect(viewport.style.height).toBe("1800px");

    // Back at scale 1 (or design mode, where the transform lives on an ancestor instead) the
    // Viewport returns to auto height.
    canvasEl.style.transform = "";
    channels[0]!.deliver({ fragment: false, height: 900, kind: "contentHeight" });
    expect(viewport.style.height).toBe("");
  });

  test("panKey arms and releases the stage pan", async () => {
    await mountReady();
    const { wrap } = surfaceForPane(PRIMARY_PANE);
    const panzoom = document.createElement("div");
    wrap.append(panzoom);
    surfaceForPane(PRIMARY_PANE).panzoomWrap = panzoom;
    channels[0]!.deliver({ held: true, kind: "panKey" });
    expect(isPanHeld()).toBe(true);
    expect(wrap.dataset.jxPanArmed).toBe("");
    channels[0]!.deliver({ held: false, kind: "panKey" });
    expect(isPanHeld()).toBe(false);
    expect(wrap.dataset.jxPanArmed).toBeUndefined();
    setPanHeld(false);
  });

  test("forwardPan pans the frame's own stage, and is refused on a stage without a pan surface", async () => {
    await mountReady();
    const surface = surfaceForPane(PRIMARY_PANE);
    const setPan = mock(() => {});
    const applyTransform = mock(() => {});
    publishStageContext(() => ({ applyTransform, canvasMode: "design", panX: 3, panY: 4, setPan }));
    const panzoom = surface.panzoomWrap ?? document.createElement("div");
    const had = surface.panzoomWrap;

    surface.panzoomWrap = null;
    channels[0]!.deliver({ dx: 5, dy: 6, kind: "forwardPan", phase: "start" });
    channels[0]!.deliver({ dx: 5, dy: 6, kind: "forwardPan", phase: "move" });
    expect(setPan).not.toHaveBeenCalled();
    expect(surface.wrap.dataset.jxPanning).toBeUndefined();

    surface.panzoomWrap = panzoom;
    channels[0]!.deliver({ dx: 0, dy: 0, kind: "forwardPan", phase: "start" });
    expect(surface.wrap.dataset.jxPanning).toBe("");
    channels[0]!.deliver({ dx: 5, dy: 6, kind: "forwardPan", phase: "move" });
    expect(setPan).toHaveBeenCalledWith(8, 10);
    expect(applyTransform).toHaveBeenCalled();
    channels[0]!.deliver({ dx: 0, dy: 0, kind: "forwardPan", phase: "end" });
    expect(surface.wrap.dataset.jxPanning).toBeUndefined();
    surface.panzoomWrap = had;
  });

  test("forwardWheel re-dispatches a wheel on wrap with the deltas and mapped cursor", async () => {
    // RedispatchWheel reads { rect, scale } = hostDragGeometry(state): scale = rect.width /
    // Iframe.clientWidth = 600 / 300 = 2, and rect left/top = 10/20. So clientX = left + x*scale =
    // 10 + 100*2 = 210 and clientY = top + y*scale = 20 + 50*2 = 120 (happy-dom drops the MouseEvent
    // Mixin props on a WheelEvent, so only the deltas/type/target are asserted off the live event).
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 240, left: 10, top: 20, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });

    /* The wheel is replayed on the stage the FRAME is mounted on, resolved through the artboard
       that owns it — not on "the canvas", which was the focused pane's and is why a wheel out of an
       unfocused pane's iframe used to pan the other one. */
    const { wrap } = surfaceForPane(PRIMARY_PANE);

    const seen: WheelEvent[] = [];
    const onWheel = (event: WheelEvent) => seen.push(event);
    wrap.addEventListener("wheel", onWheel);
    channels[0]!.deliver({
      ctrlKey: true,
      deltaX: 4,
      deltaY: 7,
      kind: "forwardWheel",
      metaKey: false,
      shiftKey: false,
      x: 100,
      y: 50,
    });
    wrap.removeEventListener("wheel", onWheel);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.type).toBe("wheel");
    expect(seen[0]!.deltaX).toBe(4);
    expect(seen[0]!.deltaY).toBe(7);
  });
});

// ─── Zoom-aware anchor math (D-2 empirical scale on the fixed-position toolbar) ──

describe("getEditBarAnchorRect zoom scaling", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("scales the snapshot rect by the empirical zoom before adding the iframe offset", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    // Empirical scale: rect.width / clientWidth = 600 / 300 → 2 (design mode zoomed to 200%).
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });

    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    channels[0]!.deliver({
      activeTags: [],
      collapsed: false,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: { height: 12, width: 30, x: 7, y: 8 },
      seq: 1,
    });

    expect(getEditBarAnchorRect()).toEqual({ height: 24, left: 114, top: 66, width: 60 });
    channels[0]!.deliver({ kind: "editEnd" });
  });

  test("scales the lastSelectionRect fallback the same way (plain selection, no session)", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: "base" }));

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 14, width: 40, x: 5, y: 9 } },
      kind: "hit",
    });

    expect(getEditBarAnchorRect()).toEqual({ height: 28, left: 110, top: 68, width: 80 });
    canvasPanels.length = 0;
  });
});

// ─── Hit-driven panel activation (the bar anchors to the panel you clicked) ─────

describe("hit → activeMedia", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("a hit in a breakpoint panel makes it the active panel; base maps to null", async () => {
    const canvasA = await mountReady();
    const canvasB = document.createElement("div");
    document.body.append(canvasB);
    await mountIframeCanvas(1, {}, canvasB, null, activeTab.value!.id);
    channels[1]!.deliver({ kind: "ready" });
    // Ack the render for the same reason `mountReady` does: the breakpoint a hit activates is
    // Written onto the tab THIS host renders, and a host adopts that identity on `renderComplete`.
    channels[1]!.deliver({ gen: 1, kind: "renderComplete" });
    canvasPanels.push(
      stagePanel({ canvas: canvasA, mediaName: "base" }),
      stagePanel({ canvas: canvasB, mediaName: "sm" }),
    );

    channels[1]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    expect(activeTab.value!.session.ui.activeMedia).toBe("sm");

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    expect(activeTab.value!.session.ui.activeMedia).toBeNull();
    canvasPanels.length = 0;
  });

  test("a git-diff panel hit never poisons the style-panel media context", async () => {
    const canvasEl = await mountReady();
    activeTab.value!.session.ui.activeMedia = "sm";
    canvasPanels.push(
      stagePanel({
        canvas: canvasEl,
        mediaName: "git-diff-current",
      }),
    );

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    expect(activeTab.value!.session.ui.activeMedia).toBe("sm");
    canvasPanels.length = 0;
  });
});

// ─── A hit in an UNFOCUSED pane writes to that pane's document ──────────────────

/* The moment two panes exist, "the tab" stops being one thing. Every doc-touching branch of the
   host's message switch already resolved its target from `state.tabId` — the tab whose document
   THIS iframe's DOM reflects — but three did not: the breakpoint a hit activates, the selection a
   hit sets, and the selection a layoutHit clears. Those three read `activeTab`, so a click in the
   pane the keyboard is NOT in wrote to the other pane's document. That is a data bug, not a layout
   one: the Style panel then edits a compound block belonging to a page nobody clicked. */
describe("hit routing across panes", () => {
  const secondaryPanels = surfaceForPane(SECONDARY_PANE).panels;

  beforeEach(() => {
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "A" }], tagName: "div" });
    secondaryPanels.length = 0;
  });

  /** A live host in the side pane rendering its own tab, with the primary's tab still focused. */
  async function mountBackgroundHost(): Promise<{ tabA: Tab; tabB: Tab; canvasEl: HTMLElement }> {
    const { openTab } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B" }], tagName: "div" },
      id: "tab-side-pane",
    });
    // `openTab` focuses what it opens; the point of the test is that the keyboard is elsewhere.
    activateTab(tabA.id);
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, {}, canvasEl, null, tabB.id);
    channels[0]!.deliver({ kind: "ready" });
    channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
    return { canvasEl, tabA, tabB };
  }

  test("the breakpoint follows the clicked pane, not the focused one", async () => {
    const { canvasEl, tabA, tabB } = await mountBackgroundHost();
    secondaryPanels.push(stagePanel({ canvas: canvasEl, mediaName: "sm" }));
    // A distinct value rather than the default, so "untouched" cannot be confused with "written
    // The same null the hit would have written".
    tabA.session.ui.activeMedia = "lg";

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });

    expect(tabB.session.ui.activeMedia).toBe("sm");
    expect(tabA.session.ui.activeMedia).toBe("lg");
  });

  test("the selection a hit sets lands on the host's tab, never on the focused tab", async () => {
    const { tabA, tabB } = await mountBackgroundHost();

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });

    expect(tabB.session.selection).toEqual([["children", 0]]);
    expect(tabA.session.selection).toEqual([]);
  });

  test("a layoutHit clears the host tab's selection and leaves the focused tab's alone", async () => {
    const { tabA, tabB } = await mountBackgroundHost();
    tabA.session.selection = [["children", 0]];
    tabB.session.selection = [["children", 0]];

    channels[0]!.deliver({
      hit: {
        className: "",
        layoutFile: "layouts/base.json",
        layoutPath: ["children", 0],
        rect: { height: 1, width: 1, x: 0, y: 0 },
        tagName: "a",
      },
      kind: "layoutHit",
    });

    expect(tabB.session.selection).toEqual([]);
    expect(tabA.session.selection).toEqual([["children", 0]]);
  });

  test("a dataScope snapshot is filed under the tab the host rendered", async () => {
    const { tabA, tabB } = await mountBackgroundHost();

    channels[0]!.deliver({ gen: 1, kind: "dataScope", scope: { posts: "3 items" } });

    expect(tabB.session.canvas.scope).toEqual({ posts: "3 items" });
    expect(tabA.session.canvas.scope).toBeNull();
  });

  /*
   * A RIGHT-click was the one gesture that still edited the other pane's document.
   *
   * `contextmenu` does not fire `click`, so `hit` — where the pane focus moves — never arrives, and
   * `contextMenu` was the only message a right-click delivered. `editor/canvas-context-menu.ts`
   * reads `activeTab.value?.doc.document` to bubble the path, and `editor/context-menu.ts` then
   * WRITES `tab.session.selection = [path]` on that document before deciding which rows to show.
   * So a right-click in the side pane moved the primary pane's selection to a path from a different
   * document and built Duplicate/Delete/Wrap against it — and when the focused document had no such
   * path, the menu returned early and the right-click did nothing at all, silently.
   */
  /**
   * {@link mountBackgroundHost}, plus the real second pane the focus can actually move into.
   *
   * `focusPane` is a lookup in `workspace.panes` — with one pane there is nowhere for the focus to
   * go, and every one of these assertions would pass by accident.
   */
  async function mountSplitBackgroundHost() {
    const { focusPane, openTab, splitRight } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B" }], tagName: "div" },
      id: "tab-side-pane",
    });
    // `splitRight` carries the FOCUSED tab into the new pane, so the split happens while tabB is.
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    focusPane(PRIMARY_PANE);
    activateTab(tabA.id);

    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    await mountIframeCanvas(1, {}, canvasEl, null, tabB.id);
    channels[0]!.deliver({ kind: "ready" });
    channels[0]!.deliver({ gen: 1, kind: "renderComplete" });
    secondaryPanels.push(stagePanel({ canvas: canvasEl, mediaName: "base" }));
    return { canvasEl, tabA, tabB };
  }

  test("a right-click in the side pane focuses it before the menu is built", async () => {
    const { tabA } = await mountSplitBackgroundHost();
    const paths: unknown[] = [];
    setCanvasContextMenuHandler({
      dismiss: () => {},
      // Read the focus AT SHOW TIME — this is exactly what the real handler does.
      show: (arg) => paths.push([workspace.activePaneId, activeTab.value?.id, arg.path]),
    });

    expect(workspace.activePaneId).toBe(PRIMARY_PANE);
    channels[0]!.deliver({ kind: "contextMenu", path: ["children", 0], x: 5, y: 7 });

    console.log(`[iframe-host] right-click in the side pane → ${JSON.stringify(paths)}`);
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
    expect(paths).toEqual([[SECONDARY_PANE, "tab-side-pane", ["children", 0]]]);
    expect(tabA.id).not.toBe("tab-side-pane");
    setCanvasContextMenuHandler({ dismiss: () => {}, show: () => {} });
  });

  /*
   * The other half of the same seam. `hit` is only posted when the click lands ON a
   * `[data-jx-path]` node, so an artboard's empty margin focused nothing. `paneFocus` carries
   * nothing but "a pointer went down in this frame".
   */
  test("`paneFocus` focuses the pane, with no hit beside it", async () => {
    const { tabA } = await mountSplitBackgroundHost();
    activateTab(tabA.id);
    expect(workspace.activePaneId).toBe(PRIMARY_PANE);

    channels[0]!.deliver({ kind: "paneFocus" });
    expect(workspace.activePaneId).toBe(SECONDARY_PANE);
  });
});

// ─── Tab identity bookkeeping details ───────────────────────────────────────────

describe("host tab-identity bookkeeping", () => {
  const firstChildText = (t: Tab) => elementChildren(t.doc.document)[0]!.textContent;

  beforeEach(() => {
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "A" }], tagName: "div" });
  });

  test("patchComplete does NOT flip the host's tab identity", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const canvasEl = await mountReady();
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B" }], tagName: "div" },
      id: "tab-b2",
    });
    await mountIframeCanvas(2, {}, canvasEl, null, tabB.id);
    // A patch ack for the new gen must not adopt the pending identity…
    channels[0]!.deliver({ gen: 2, kind: "patchComplete" });
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "still A",
    });
    expect(firstChildText(tabA)).toBe("still A");
    expect(firstChildText(tabB)).toBe("B");
  });

  test("renderError prunes the pending identity — a later matching ack cannot adopt it", async () => {
    const { openTab } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const canvasEl = await mountReady();
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B" }], tagName: "div" },
      id: "tab-b3",
    });
    await mountIframeCanvas(2, {}, canvasEl, null, tabB.id);
    channels[0]!.deliver({ gen: 2, kind: "renderError", message: "boom" });
    channels[0]!.deliver({ gen: 2, kind: "renderComplete" });
    channels[0]!.deliver({
      children: null,
      kind: "editCommit",
      path: ["children", 0],
      textContent: "routed to A",
    });
    expect(firstChildText(tabA)).toBe("routed to A");
    expect(firstChildText(tabB)).toBe("B");
  });

  test("postPatchToHosts skips hosts rendering another tab's document", async () => {
    const canvasEl = await mountReady();
    channels[0]!.posts.length = 0;
    // On a STAGE, because the generation a patch carries is the stage's — see the finding-9 test
    // In `canvas-idle.test.ts` for what a host with no resolvable stage is answered with now.
    canvasPanels.push(stagePanel({ canvas: canvasEl, ready: true }));
    const ops: JxDocOp[] = [
      { key: "textContent", op: "set-key", path: ["children", 0], value: "x" },
    ];
    expect(postPatchToHosts(ops, "some-other-tab")).toBe(0);
    expect(channels[0]!.posts.some((p) => p.kind === "patch")).toBe(false);
    // …while the owning tab's patches go through.
    expect(postPatchToHosts(ops, activeTab.value!.id)).toBe(1);
    canvasPanels.length = 0;
  });

  test("commitActiveEditSession posts endEdit to the active edit host only while editing", async () => {
    await mountReady();
    commitActiveEditSession();
    expect(channels[0]!.posts.some((p) => p.kind === "endEdit")).toBe(false);

    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    commitActiveEditSession();
    expect(channels[0]!.posts.some((p) => p.kind === "endEdit")).toBe(true);
    channels[0]!.deliver({ kind: "editEnd" });
  });
});

// ─── Slash-menu + context-menu bridge cases (host-side coordinate conversion) ────

describe("slash/context bridge messages", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("slashShow converts the rect by the empirical scale + offset; select/dismiss round-trip", async () => {
    const shown: CanvasSlashRequest[] = [];
    const navs: string[] = [];
    let dismissed = 0;
    setCanvasSlashHandler({
      dismiss: () => {
        dismissed += 1;
      },
      nav: (key) => navs.push(key),
      show: (req) => shown.push(req),
    });
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });

    channels[0]!.deliver({
      filter: "he",
      kind: "slashShow",
      rect: { height: 12, width: 30, x: 10, y: 20 },
    });
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      filter: "he",
      rect: { bottom: 114, height: 24, left: 120, top: 90, width: 60 },
    });

    channels[0]!.posts.length = 0;
    shown[0]!.onSelect({ description: "d", label: "Paragraph", tag: "p" });
    expect(channels[0]!.posts).toContainEqual({
      cmd: { description: "d", label: "Paragraph", tag: "p" },
      kind: "slashSelect",
    });
    shown[0]!.onDismiss();
    expect(channels[0]!.posts).toContainEqual({ kind: "slashDismissed" });

    channels[0]!.deliver({ key: "ArrowDown", kind: "slashNav" });
    expect(navs).toEqual(["ArrowDown"]);
    channels[0]!.deliver({ kind: "slashDismiss" });
    expect(dismissed).toBe(1);
  });

  test("contextMenu converts coords, passes the path (or null), and a hit dismisses", async () => {
    const shows: { path: (string | number)[] | null; clientX: number; clientY: number }[] = [];
    let dismissed = 0;
    setCanvasContextMenuHandler({
      dismiss: () => {
        dismissed += 1;
      },
      show: (args) => shows.push(args),
    });
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    stubRect(iframe, { height: 480, left: 100, top: 50, width: 600 });
    Object.defineProperty(iframe, "clientWidth", { configurable: true, value: 300 });

    channels[0]!.deliver({ kind: "contextMenu", path: ["children", 1], x: 5, y: 7 });
    expect(shows[0]).toEqual({ clientX: 110, clientY: 64, path: ["children", 1] });

    channels[0]!.deliver({ kind: "contextMenu", path: null, x: 1, y: 1 });
    expect(shows[1]!.path).toBeNull();

    channels[0]!.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    expect(dismissed).toBe(1);
  });
});

// ─── Stylebook host capability: tag-addressed hits, live styleUpdate, pan ────────

const { serializeJxPath } = await import("../src/canvas/path-mapping");

describe("stylebook host capability", () => {
  // Card → preview → specimen root (p) → nested child (b), mirroring buildStylebookDoc's shape.
  const CARD_PATH = ["children", 0, "children", 1, "children", 0];
  const SPECIMEN_PATH = [...CARD_PATH, "children", 0, "children", 0];
  const NESTED_PATH = [...SPECIMEN_PATH, "children", 0];

  function makeGenerated() {
    return {
      doc: { attributes: { class: "sb-root" }, children: [], tagName: "div" },
      pathToTag: new Map([
        [serializeJxPath(CARD_PATH), "p"],
        [serializeJxPath([...CARD_PATH, "children", 0]), "p"],
        [serializeJxPath(SPECIMEN_PATH), "p"],
        [serializeJxPath(NESTED_PATH), "p b"],
      ]),
      tagToCardPath: new Map<string, (string | number)[]>([["p", CARD_PATH]]),
    };
  }

  async function mountStylebookReady(widthPx: number | null = 480) {
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    mountStylebookCanvas(9, makeGenerated(), canvasEl, widthPx);
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.deliver({ gen: 9, kind: "renderComplete" });
    await flush();
    return { canvasEl, channel };
  }

  beforeEach(() => {
    resetWorkspaceWithTab();
    canvasPanels.length = 0;
    setStylebookHitHandler(() => {});
  });

  test("mountStylebookCanvas posts the pre-generated doc as a stylebook render — no resolveCanvasDocument, no siteStyle, fixed width", async () => {
    const { canvasEl, channel } = await mountStylebookReady(768);
    expect(resolveCalls).toBe(0);
    const render = channel.posts.find(ofKind("render"))!;
    expect(render).toMatchObject({ gen: 9, kind: "render", mode: "stylebook", siteStyle: null });
    expect(render.mapperCtx.canvasMode).toBe("stylebook");
    // Doc and shadowDoc are independent plain clones (fake channels pass by reference).
    expect(render.doc).toEqual(render.shadowDoc);
    expect(render.doc).not.toBe(render.shadowDoc);
    const iframe = canvasEl.querySelector("iframe")!;
    expect(iframe.style.width).toBe("768px");
  });

  test("caretDismissed leaves a stylebook host's document selection alone", async () => {
    const { channel } = await mountStylebookReady(480);
    channel.deliver({ kind: "caretDismissed", path: SPECIMEN_PATH });
    expect(activeTab.value?.session.selection).toEqual([]);
  });

  test("a chip pressed in a stylebook frame is nobody's: the stylebook draws no document", async () => {
    const { channel } = await mountStylebookReady(480);
    const clicks: CanvasTagClick[] = [];
    setCanvasTagClickHandler((click) => clicks.push(click));
    try {
      channel.deliver({
        active: true,
        kind: "tagClick",
        occurrence: 0,
        path: ["children", 0],
        rect: { height: 1, width: 1, x: 0, y: 0 },
        ref: null,
        source: "${state.x}",
      });
      expect(clicks).toEqual([]);
    } finally {
      setCanvasTagClickHandler(null);
    }
  });

  test("a null width mounts full-width (the no-$media single panel)", async () => {
    const { canvasEl } = await mountStylebookReady(null);
    const iframe = canvasEl.querySelector("iframe")!;
    expect(iframe.style.width).toBe("100%");
  });

  test("a specimen hit decodes to its tag (nearest mapped ancestor), routes to the handler with the panel's media, draws a labelled box, and never writes session.selection", async () => {
    const hits: [string | null, string | null][] = [];
    setStylebookHitHandler((tag, media) => hits.push([tag, media]));
    const { canvasEl, channel } = await mountStylebookReady();
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: "sm" }));

    // A hit on an UNMAPPED descendant of the nested <b> trims pairwise up to "p b".
    channel.deliver({
      hit: {
        path: [...NESTED_PATH, "children", 2],
        rect: { height: 20, width: 100, x: 10, y: 5 },
      },
      kind: "hit",
    });
    expect(hits).toEqual([["p b", "sm"]]);
    expect(activeTab.value?.session.selection).toEqual([]);
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");
    expect(partOf(sel, ".overlay-label").textContent).toBe("<p b>");

    // Chrome (unmapped all the way up) → null tag, box cleared.
    channel.deliver({
      hit: { path: ["children", 0], rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    expect(hits).toEqual([
      ["p b", "sm"],
      [null, "sm"],
    ]);
    expect(sel.style.display).toBe("none");
  });

  test("hover decodes to a tag and suppresses the box over the SELECTED tag", async () => {
    const { canvasEl, channel } = await mountStylebookReady();
    shell.stylebook.selection = "p";
    await flush();
    const hover = partOf(canvasEl, ".overlay-hover");

    channel.deliver({
      hit: { path: SPECIMEN_PATH, rect: { height: 8, width: 40, x: 2, y: 3 } },
      kind: "hover",
    });
    expect(hover.style.display).toBe("none");

    channel.deliver({
      hit: { path: NESTED_PATH, rect: { height: 8, width: 40, x: 2, y: 3 } },
      kind: "hover",
    });
    expect(hover.style.display).toBe("block");

    channel.deliver({ hit: null, kind: "hover" });
    expect(hover.style.display).toBe("none");
  });

  test("insertZones and contextMenu are inert on stylebook hosts", async () => {
    const shows: unknown[] = [];
    setCanvasContextMenuHandler({ dismiss: () => {}, show: (a) => shows.push(a) });
    const { canvasEl, channel } = await mountStylebookReady();

    channel.deliver({
      kind: "insertZones",
      zones: [
        {
          edge: "top",
          index: 0,
          insertParentPath: [],
          rect: { height: 10, width: 10, x: 0, y: 0 },
        },
      ],
    });
    const plus = partOf(canvasEl, ".insertion-helper");
    expect(plus.style.display).toBe("none");

    channel.deliver({ kind: "contextMenu", path: SPECIMEN_PATH, x: 5, y: 7 });
    expect(shows).toHaveLength(0);

    setCanvasContextMenuHandler({ dismiss: () => {}, show: () => {} });
  });

  test("the selection watcher measures the selected tag's CARD; the geometry reply draws the labelled box", async () => {
    const { canvasEl, channel } = await mountStylebookReady();
    channel.posts.length = 0;

    shell.stylebook.selection = "p";
    await flush();
    const measure = channel.posts.find(ofKind("measure"))!;
    expect(measure).toMatchObject({ kind: "measure", paths: [CARD_PATH] });

    channel.deliver({
      hits: [{ path: CARD_PATH, rect: { height: 40, width: 200, x: 12, y: 30 } }],
      kind: "geometry",
      reqId: measure.reqId,
    });
    const sel = partOf(canvasEl, ".overlay-selection");
    expect(sel.style.display).toBe("block");
    expect(sel.style.left).toBe("12px");
    expect(partOf(sel, ".overlay-label").textContent).toBe("<p>");

    // A tag with no card in this host's doc clears the box without a round-trip.
    channel.posts.length = 0;
    shell.stylebook.selection = "table";
    await flush();
    expect(channel.posts.some((p) => p.kind === "measure")).toBe(false);
    expect(sel.style.display).toBe("none");
  });

  test("postStyleUpdateToStylebookHosts gen-tags per stylebook host and skips page hosts", async () => {
    // A regular page host first (channels[0]) …
    await mountReady();
    // … then a live stylebook host (channels[1]).
    const { channel } = await mountStylebookReady();
    channels[0]!.posts.length = 0;
    channel.posts.length = 0;

    const posted = postStyleUpdateToStylebookHosts({
      "& .element-card-preview p": { color: "blue" },
    });
    expect(posted).toBe(1);
    const update = channel.posts.find(ofKind("styleUpdate"))!;
    // Tagged with the host's last RENDERED gen (9), so a stale update is dropped iframe-side.
    expect(update).toMatchObject({ gen: 9, kind: "styleUpdate" });
    expect(channels[0]!.posts.some((p) => p.kind === "styleUpdate")).toBe(false);
  });

  test("postStyleUpdateToStylebookHosts returns 0 with no live stylebook host (caller falls back to a full render)", async () => {
    await mountReady();
    expect(postStyleUpdateToStylebookHosts({})).toBe(0);
  });

  test("panToStylebookTag measures the card via a dedicated reqId whose geometry reply pans instead of drawing the selection", async () => {
    const wrap = document.createElement("div");
    wrap.id = "canvas-wrap";
    document.body.append(wrap);
    initShellRefs();
    registerPrimaryStage();

    const { canvasEl, channel } = await mountStylebookReady();
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: null }));
    channel.posts.length = 0;

    panToStylebookTag("p");
    const measure = channel.posts.find(ofKind("measure"))!;
    expect(measure).toMatchObject({ kind: "measure", paths: [CARD_PATH] });

    const sel = partOf(canvasEl, ".overlay-selection");
    channel.deliver({
      hits: [{ path: CARD_PATH, rect: { height: 40, width: 200, x: 12, y: 500 } }],
      kind: "geometry",
      reqId: measure.reqId,
    });
    // The pan branch consumed the reply — the selection box was not (re)drawn from it.
    expect(sel.style.display).toBe("none");

    // An unknown tag posts nothing.
    channel.posts.length = 0;
    panToStylebookTag("nope");
    expect(channel.posts).toHaveLength(0);
  });

  test("a pan asked for before the stylebook canvas exists is served by its first render", async () => {
    /* The Styles panel's element row, clicked from the Variables view: the pane is switched to
       Elements and the tag selected and panned to in one tick, before the frame that draws its card
       has been mounted. The pan waits for that frame instead of being dropped. */
    const wrap = document.createElement("div");
    wrap.id = "canvas-wrap";
    document.body.append(wrap);
    initShellRefs();
    registerPrimaryStage();

    shell.stylebook.selection = "p";
    panToStylebookTag("p");

    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: null }));
    mountStylebookCanvas(9, makeGenerated(), canvasEl, 480);
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.posts.length = 0;
    channel.deliver({ gen: 9, kind: "renderComplete" });
    await flush();
    const measures = channel.posts.filter(ofKind("measure"));
    // The selection's own measure, and the kept pan's, under its own id.
    expect(measures.map((m) => m.paths)).toEqual([[CARD_PATH], [CARD_PATH]]);
    expect(measures[1]!.reqId).not.toBe(measures[0]!.reqId);

    // Served once: the next render pans nowhere.
    channel.posts.length = 0;
    channel.deliver({ gen: 10, kind: "renderComplete" });
    await flush();
    expect(channel.posts.filter(ofKind("measure"))).toHaveLength(1);
  });

  test("a kept pan the author has moved past is forgotten, not served late", async () => {
    const wrap = document.createElement("div");
    wrap.id = "canvas-wrap";
    document.body.append(wrap);
    initShellRefs();
    registerPrimaryStage();

    shell.stylebook.selection = "p";
    panToStylebookTag("p");
    shell.stylebook.selection = "h1";

    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: null }));
    mountStylebookCanvas(9, makeGenerated(), canvasEl, 480);
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.posts.length = 0;
    channel.deliver({ gen: 9, kind: "renderComplete" });
    await flush();
    // `h1` has no card in this catalogue, so the selection measures nothing, and nothing pans.
    expect(channel.posts.filter(ofKind("measure"))).toHaveLength(0);
    shell.stylebook.selection = "p";
    channel.posts.length = 0;
    channel.deliver({ gen: 10, kind: "renderComplete" });
    await flush();
    // `p` is selected again, but the old request was dropped: one measure, the selection's.
    expect(channel.posts.filter(ofKind("measure"))).toHaveLength(1);
  });

  test("a pan posted while the selection measure is in flight leaves the selection reply current", async () => {
    // The Styles Outline's row click: `selectStylebookTag(tag, …, { panCanvas: true })` moves the
    // Selection (the watcher posts a measure) and pans in the SAME tick. The pan's id must not
    // Retire the selection request, or the specimen is centred and never outlined.
    const wrap = document.createElement("div");
    wrap.id = "canvas-wrap";
    document.body.append(wrap);
    initShellRefs();
    registerPrimaryStage();

    const { canvasEl, channel } = await mountStylebookReady();
    canvasPanels.push(stagePanel({ canvas: canvasEl, mediaName: null }));
    channel.posts.length = 0;

    shell.stylebook.selection = "p";
    await flush();
    panToStylebookTag("p");
    const [selMeasure, panMeasure] = channel.posts.filter(ofKind("measure"));
    expect(selMeasure).toBeDefined();
    expect(panMeasure).toBeDefined();
    expect(panMeasure!.reqId).not.toBe(selMeasure!.reqId);

    const sel = partOf(canvasEl, ".overlay-selection");
    channel.deliver({
      hits: [{ path: CARD_PATH, rect: { height: 40, width: 200, x: 12, y: 30 } }],
      kind: "geometry",
      reqId: selMeasure!.reqId,
    });
    channel.deliver({
      hits: [{ path: CARD_PATH, rect: { height: 40, width: 200, x: 12, y: 30 } }],
      kind: "geometry",
      reqId: panMeasure!.reqId,
    });
    expect(sel.style.display).toBe("block");
    expect(partOf(sel, ".overlay-label").textContent).toBe("<p>");
  });

  test("a selection reply that lands after the selection was cleared draws nothing", async () => {
    const { canvasEl, channel } = await mountStylebookReady();
    channel.posts.length = 0;
    shell.stylebook.selection = "p";
    await flush();
    const measure = channel.posts.find(ofKind("measure"))!;
    shell.stylebook.selection = null;
    await flush();
    channel.deliver({
      hits: [{ path: CARD_PATH, rect: { height: 40, width: 200, x: 12, y: 30 } }],
      kind: "geometry",
      reqId: measure.reqId,
    });
    expect(partOf(canvasEl, ".overlay-selection").style.display).toBe("none");
  });

  test("a later page mount on the same canvas clears the stylebook capability", async () => {
    const hits: unknown[] = [];
    setStylebookHitHandler((tag) => hits.push(tag));
    const { canvasEl, channel } = await mountStylebookReady();

    await mountIframeCanvas(10, {}, canvasEl, null, activeTab.value!.id);
    channel.deliver({ gen: 10, kind: "renderComplete" });

    channel.deliver({
      hit: { path: SPECIMEN_PATH, rect: { height: 1, width: 1, x: 0, y: 0 } },
      kind: "hit",
    });
    // Routed as a normal document hit: session.selection written, no stylebook decode.
    expect(hits).toHaveLength(0);
    expect(activeTab.value?.session.selection).toEqual([SPECIMEN_PATH]);
  });
});

// ─── External file drops (flow 5) ─────────────────────────────────────────────

describe("external file drop dispatch", () => {
  /** One call the injected file-drop handler received, as much of it as a test records. */
  interface FileDropCall {
    tab?: Tab | null;
    files: File[];
    dropHit?: FileDropHit | null;
    dropPreview?: DropPreview | null;
  }

  const hit = (tagName: string): FileDropHit => ({
    path: ["children", 0],
    rect: { height: 20, width: 100, x: 10, y: 5 },
    tagName,
  });
  const preview = (): DropPreview => ({
    edge: "top",
    instruction: "reorder-above",
    referenceRect: { height: 20, width: 100, x: 0, y: 40 },
    targetPath: ["children", 1],
  });

  beforeEach(() => {
    resetWorkspaceWithTab();
    setFileDropHandler(() => {});
  });

  test("hovering an image shows the replace highlight, not the insert indicator", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ hit: hit("img"), kind: "fileDragOver", preview: preview() });

    const replace = partOf(canvasEl, ".canvas-replace-target");
    const drop = partOf(canvasEl, ".canvas-drop-indicator");
    expect(replace.style.display).toBe("block");
    // The two answer different questions; showing both at once would be ambiguous.
    expect(drop.style.display).toBe("none");
  });

  test("hovering anything else shows the insert indicator", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ hit: hit("div"), kind: "fileDragOver", preview: preview() });

    expect(partOf(canvasEl, ".canvas-replace-target").style.display).toBe("none");
    expect(partOf(canvasEl, ".canvas-drop-indicator").style.display).toBe("block");
  });

  test("fileDragLeave clears both affordances", async () => {
    const canvasEl = await mountReady();
    channels[0]!.deliver({ hit: hit("img"), kind: "fileDragOver", preview: preview() });
    channels[0]!.deliver({ kind: "fileDragLeave" });

    expect(partOf(canvasEl, ".canvas-replace-target").style.display).toBe("none");
    expect(partOf(canvasEl, ".canvas-drop-indicator").style.display).toBe("none");
  });

  test("fileDrop routes the files, hit and preview to the injected handler", async () => {
    const calls: FileDropCall[] = [];
    setFileDropHandler((tab, files, dropHit, dropPreview) => {
      calls.push({ dropHit, dropPreview, files, tab });
    });
    const canvasEl = await mountReady();
    const file = new File(["x"], "a.png");

    channels[0]!.deliver({ files: [file], hit: hit("img"), kind: "fileDrop", preview: preview() });

    expect(calls).toHaveLength(1);
    // The drop routes to the host's OWN tab, not activeTab at message time.
    expect(calls[0]!.tab).toBe(activeTab.value);
    expect(calls[0]!.files).toEqual([file]);
    expect(calls[0]!.dropHit).toMatchObject({ tagName: "img" });
    // The affordance clears on drop, before the async upload starts.
    expect(partOf(canvasEl, ".canvas-replace-target").style.display).toBe("none");
  });

  test("a specimen catalog is never a file-drop target", async () => {
    const calls: FileDropCall[] = [];
    setFileDropHandler((_tab, files) => {
      calls.push({ files });
    });
    const canvasEl = document.createElement("div");
    document.body.append(canvasEl);
    mountStylebookCanvas(
      9,
      { doc: { children: [], tagName: "div" }, pathToTag: new Map(), tagToCardPath: new Map() },
      canvasEl,
      480,
    );
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.deliver({ gen: 9, kind: "renderComplete" });

    channel.deliver({ hit: hit("img"), kind: "fileDragOver", preview: preview() });
    channel.deliver({
      files: [new File(["x"], "a.png")],
      hit: null,
      kind: "fileDrop",
      preview: null,
    });

    expect(calls).toEqual([]);
    expect(partOf(canvasEl, ".canvas-replace-target").style.display).toBe("none");
  });

  test("the canvas gutter accepts a file drop and appends to the root", async () => {
    const calls: FileDropCall[] = [];
    setFileDropHandler((_tab, files, dropHit, dropPreview) => {
      calls.push({ dropHit, dropPreview, files });
    });
    const canvasEl = await mountReady();
    const file = new File(["x"], "a.png");

    const over = new MouseEvent("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(over, "dataTransfer", {
      value: { dropEffect: "none", files: [], types: ["Files"] },
    });
    canvasEl.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);

    const drop = new MouseEvent("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"] } });
    canvasEl.dispatchEvent(drop);

    expect(calls).toHaveLength(1);
    // No position resolved on the gutter — the handler appends to the document root.
    expect(calls[0]!.dropHit).toBeNull();
    expect(calls[0]!.dropPreview).toBeNull();
  });

  test("a non-file drag over the gutter is left alone", async () => {
    const canvasEl = await mountReady();
    const over = new MouseEvent("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(over, "dataTransfer", { value: { types: ["text/plain"] } });
    canvasEl.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(false);
  });
});

// ─── Caret.active across the bridge ─────────────────────────────────────────────
// The inline-edit session runs inside the cross-origin canvas frame, so the parent bundle's own
// IsEditing() is permanently false. The host derives the answer from the three messages the bridge
// Already carries, and the editor's ⌘C/⌘X/⌘V guard reads it.

describe("isCaretActive", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("false with no session", async () => {
    await mountReady();
    expect(isCaretActive()).toBe(false);
  });

  test("editStart opens it and editEnd closes it", async () => {
    await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    expect(isCaretActive()).toBe(true);
    channels[0]!.deliver({ kind: "editEnd" });
    expect(isCaretActive()).toBe(false);
  });

  test("a selectionChanged snapshot alone proves the caret is live", async () => {
    // A snapshot only ever posts from a live session, so it recovers the flag if the editStart that
    // Opened the session never landed.
    await mountReady();
    channels[0]!.deliver({
      activeTags: [],
      collapsed: false,
      kind: "selectionChanged",
      link: { active: false, href: null },
      localScope: null,
      path: ["children", 0],
      rect: null,
      seq: 1,
    });
    expect(isCaretActive()).toBe(true);
    channels[0]!.deliver({ kind: "editEnd" });
    expect(isCaretActive()).toBe(false);
  });

  test("a frame torn down mid-session cannot latch the flag on", async () => {
    // No editEnd ever arrives when the iframe goes away with the caret in it (a mode switch, a
    // Closed tab) — a stored boolean would go on stealing ⌘C forever.
    const canvasEl = await mountReady();
    channels[0]!.deliver({ kind: "editStart", path: ["children", 0] });
    expect(isCaretActive()).toBe(true);
    canvasEl.remove();
    expect(isCaretActive()).toBe(false);
  });
});

// ─── The frame box follows the measurement ──────────────────────────────────────

describe("frame sizing is derived from the measurement", () => {
  beforeEach(() => {
    resetWorkspaceWithTab();
  });

  test("a page grows to its content and keeps the floor; a fragment drops it", async () => {
    const canvasEl = await mountReady();
    const iframe = canvasEl.querySelector("iframe")!;
    channels[0]!.deliver({ fragment: false, height: 1234, kind: "contentHeight" });
    expect(iframe.style.height).toBe("1234px");
    expect(iframe.style.minHeight).toBe("480px");
    channels[0]!.deliver({ fragment: true, height: 300, kind: "contentHeight" });
    expect(iframe.style.height).toBe("300px");
    expect(iframe.style.minHeight).toBe("0px");
  });
});

// ─── releaseCanvasHosts ───────────────────────────────────────────────────────

/*
 * The one NON-lazy path out of `liveHosts`, and the reason a pane can go away without leaking.
 *
 * Eleven sites prune a disconnected host when they happen to walk the set. That is enough to stop a
 * dead frame being POSTED to and is not enough to release it: `iframe-channel.ts` adds a `window`
 * "message" listener that only `dispose()` removes, and until this landed the sole parent-side
 * `dispose()` was the URL-change rebuild in `ensureHost`. So every mode transition — which detaches
 * every artboard — and every closed pane left one live listener and one overlay subtree per frame,
 * for the life of the window.
 *
 * "Stopped iterating" and "disposed" are different states, and only the second is what a teardown
 * owes. These assertions distinguish them: the channel says it was disposed, the iframe and the
 * overlay are out of the DOM, and a second release finds nothing left to do.
 */
describe("releaseCanvasHosts", () => {
  test("disposes the channel, removes the frame and the overlay, and says how many", async () => {
    const stage = document.createElement("div");
    document.body.append(stage);
    const canvasEl = document.createElement("div");
    stage.append(canvasEl);

    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    channels[0]!.deliver({ kind: "ready" });
    const iframe = canvasEl.querySelector("iframe")!;
    expect(iframe.isConnected).toBe(true);
    expect(channels[0]!.disposed).toBeFalsy();

    expect(releaseCanvasHosts(stage)).toBe(1);

    // Not "the variable was nulled": the channel was disposed and the DOM is gone.
    expect(channels[0]!.disposed).toBe(true);
    expect(iframe.isConnected).toBe(false);
    expect(canvasEl.querySelector("iframe")).toBeNull();
    expect(canvasEl.querySelector(".jx-canvas-iframe-overlay")).toBeNull();
    // And the host is out of `liveHosts`, so nothing posts to it again.
    expect(releaseCanvasHosts(stage)).toBe(0);
  });

  test("releases only the hosts under the root it was given", async () => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    document.body.append(a, b);
    const canvasA = document.createElement("div");
    const canvasB = document.createElement("div");
    a.append(canvasA);
    b.append(canvasB);

    await mountIframeCanvas(1, { tagName: "div" }, canvasA);
    await mountIframeCanvas(2, { tagName: "div" }, canvasB);
    expect(channels).toHaveLength(2);

    // Unsplitting releases ONE pane's frames. A release that took both would tear down the pane
    // That is still on screen — which is exactly what a `liveHosts.clear()` would have done.
    expect(releaseCanvasHosts(a)).toBe(1);
    expect(channels[0]!.disposed).toBe(true);
    expect(channels[1]!.disposed).toBeFalsy();
    expect(canvasB.querySelector("iframe")).toBeTruthy();

    expect(releaseCanvasHosts(b)).toBe(1);
    expect(channels[1]!.disposed).toBe(true);
  });

  test("a mounted-then-released host leaves no idle blocker behind", async () => {
    const stage = document.createElement("div");
    document.body.append(stage);
    const canvasEl = document.createElement("div");
    stage.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    // Un-acked: `pendingTabIds` holds gen 1, which `canvasIdleBlockers()` reports.
    expect(canvasIdleBlockers().length).toBeGreaterThan(0);
    releaseCanvasHosts(stage);
    // The assertion the `screenshots` lane depends on, and its single hard-red failure mode.
    expect(canvasIdleBlockers()).toEqual([]);
  });
});

// ─── Selection and presence are per-pane fan-outs ───────────────────────────────

describe("selection measures are routed by the host's own tab", () => {
  beforeEach(() => {
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "A" }], tagName: "div" });
  });

  /** The `measure` posts a channel received, as bare path arrays. */
  const measures = (channel: FakeChannel) =>
    channel.posts.filter((p) => p.kind === "measure").map((p) => p.paths);

  /**
   * Two panes, each with a live host on its own tab, and the keyboard in the primary.
   *
   * This is the arrangement the whole defect needs: with ONE pane, "the focused tab" and "this
   * host's tab" are the same answer and the missing filter is invisible.
   */
  async function twoPanesTwoHosts() {
    const { focusPane, openTab, splitRight } = await import("../src/workspace/workspace");
    const tabA = activeTab.value!;
    const tabB = openTab({
      document: { children: [{ tagName: "p", textContent: "B" }], tagName: "div" },
      id: "tab-sel-side",
    });
    expect(splitRight()?.id).toBe(SECONDARY_PANE);
    focusPane(PRIMARY_PANE);

    const elA = document.createElement("div");
    const elB = document.createElement("div");
    document.body.append(elA, elB);
    await mountIframeCanvas(1, {}, elA, null, tabA.id);
    const chA = channels.at(-1)!;
    chA.deliver({ kind: "ready" });
    chA.deliver({ gen: 1, kind: "renderComplete" });
    await mountIframeCanvas(2, {}, elB, null, tabB.id);
    const chB = channels.at(-1)!;
    chB.deliver({ kind: "ready" });
    chB.deliver({ gen: 2, kind: "renderComplete" });
    chA.posts.length = 0;
    chB.posts.length = 0;
    return { chA, chB, elA, elB, tabA, tabB };
  }

  /** What a host believes it has selected — the bookkeeping the foreign paths used to overwrite. */
  const selectionOf = (el: HTMLElement) => hostForCanvas(el)?.selectionPaths;

  test("the focused pane's selection is measured in its own frame and in no other", async () => {
    /* `ensureSelectionWatch` read `activeTab` and posted to every entry in `liveHosts` with no
       `host.tabId === tab.id` gate — unlike `postPatchToHosts`, `requestCanvasEval` and
       `flushCanvasEdits`, which all filter. The side pane's frame was asked to measure paths from a
       document it is not showing, and its own `selectionPath`/`selectionPaths` were overwritten
       with them. */
    const { chA, chB, elA, elB, tabA } = await twoPanesTwoHosts();

    tabA.session.selection = [["children", 0]];
    await flush();

    console.log(
      `[iframe-host] measures posted to the primary frame: ${JSON.stringify(measures(chA))}  ` +
        `to the SIDE frame: ${JSON.stringify(measures(chB))}`,
    );
    expect(measures(chA)).toEqual([[["children", 0]]]);
    expect(measures(chB)).toEqual([]);
    expect(selectionOf(elA)).toEqual([["children", 0]]);
    expect(selectionOf(elB)).toEqual([]);
  });

  test("the UNFOCUSED pane can show a selection of its own", async () => {
    /* The other half, and the worse one: `requestSelection`'s `if (!primary)` branch clears the
       overlay, so the focused pane merely having nothing selected erased the side pane's box on
       every pass. The unfocused pane could never draw a selection at all. */
    const { chA, chB, elA, elB, tabA, tabB } = await twoPanesTwoHosts();

    tabA.session.selection = [];
    tabB.session.selection = [["children", 1]];
    await flush();

    expect(measures(chB)).toEqual([[["children", 1]]]);
    expect(measures(chA)).toEqual([]);
    // And each host's own bookkeeping is its own document's, not the focused pane's.
    expect(selectionOf(elB)).toEqual([["children", 1]]);
    expect(selectionOf(elA)).toEqual([]);
  });
});

describe("a released host takes its edit session with it", () => {
  beforeEach(() => {
    resetWorkspaceWithTab({ children: [{ tagName: "p", textContent: "A" }], tagName: "div" });
  });

  test("releasing the host ends the session instead of leaving a toolbar over nothing", async () => {
    /* `releaseHost` cleared the channel, the overlay, the frame, every pending reply and both
       registries — and left `activeEditHost` pointing at the host it had just destroyed. Unsplit a
       pane with a live inline-edit caret and `getEditSnapshot()` still answered `editing: true`, so
       the format toolbar stayed up anchored to a detached frame, and `commitActiveEditSession()`
       posted through `iframe.contentWindow?.postMessage` on a removed frame — optional-chained, so
       the author's edit was lost without a word. */
    const stage = document.createElement("div");
    document.body.append(stage);
    const canvasEl = document.createElement("div");
    stage.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.deliver({ kind: "editStart", path: ["children", 0] });

    expect(getEditSnapshot().editing).toBe(true);
    expect(isCaretActive()).toBe(true);

    expect(releaseCanvasHosts(stage)).toBe(1);

    expect(getEditSnapshot()).toEqual({ editing: false, editingProp: null, snapshot: null });
    expect(isCaretActive()).toBe(false);
    // And the commit does not pretend: no `endEdit` is posted into a frame that cannot receive it.
    channel.posts.length = 0;
    commitActiveEditSession();
    expect(channel.posts).toEqual([]);
  });

  test("a pending '+' grace timer is cancelled with the host", async () => {
    const stage = document.createElement("div");
    document.body.append(stage);
    const canvasEl = document.createElement("div");
    stage.append(canvasEl);
    await mountIframeCanvas(1, { tagName: "div" }, canvasEl);
    const channel = channels.at(-1)!;
    channel.deliver({ kind: "ready" });
    channel.deliver({
      kind: "insertZones",
      zones: [
        {
          edge: "top",
          index: 1,
          insertParentPath: ["children", 0],
          rect: { height: 0, width: 300, x: 10, y: 200 },
        },
      ],
    });
    // A null post arms the grace timer rather than hiding at once.
    channel.deliver({ kind: "insertZones", zones: null });
    const host = hostOf(canvasEl);
    expect(host.insertHideTimer).not.toBeNull();

    releaseCanvasHosts(stage);

    // A timer holding a released host is a callback that will run against a dead overlay.
    expect(host.insertHideTimer).toBeNull();
  });
});

// ─── An invoker's click, answered through the records ────────────────────────

describe("commandTargetClick", () => {
  const opened: { kind: "popover" | "dialog"; tab: string; path: unknown }[] = [];

  async function withRegistry(document: JxMutableNode) {
    const { createCommandRegistry } = await import("../src/commands/registry");
    const { canvasViewCommands } = await import("../src/canvas/canvas-utils");
    const { setActiveRegistry } = await import("../src/commands/active-registry");
    const { makeContext } = await import("../src/commands/context");
    const registry = createCommandRegistry({
      getContext: () => makeContext({ document: { open: true } }),
    });
    registry.registerAll(
      canvasViewCommands({
        getCanvasMode: () => "design",
        renderPane: () => {},
        setCanvasMode: () => {},
        setOpenDialog: (tab, path) => {
          opened.push({ kind: "dialog", path, tab: tab.id });
        },
        setOpenPopover: (tab, path) => {
          opened.push({ kind: "popover", path, tab: tab.id });
        },
        setResolvingOpen: () => {},
      }),
    );
    setActiveRegistry(registry);
    await mountReady();
    const tab = activeTab.value!;
    tab.doc.document = document;
    return { setActiveRegistry, tab };
  }

  test("only a current direct string binding sets a canvas override", async () => {
    const doc = {
      children: ["q", "record/nested", "count", "computed", "unknown"].map((name) => ({
        tagName: "input",
        value: { $ref: `#/state/${name}` },
      })),
      state: { q: "old", record: { nested: "" }, count: 1, computed: { $expression: "q" } },
      tagName: "div",
    };
    const { setActiveRegistry, tab } = await withRegistry(doc);
    try {
      const send = (gen: number, index: number, value: string) =>
        channels[0]!.deliver({ gen, kind: "stateInput", path: ["children", index], value });
      send(0, 0, "stale");
      for (const index of [1, 2, 3, 4, 5]) {
        send(1, index, "ignored");
      }
      expect(tab.session.ui.stateValues).toEqual({});
      send(1, 0, "new");
      expect(tab.session.ui.stateValues).toEqual({ q: "new" });
      expect(doc.state.q).toBe("old");
      send(1, 0, "");
      expect(tab.session.ui.stateValues).toEqual({ q: "" });
      // Typing the document's own value back clears the override instead of storing a copy of it.
      send(1, 0, "old");
      expect(tab.session.ui.stateValues).toEqual({});
    } finally {
      setActiveRegistry(null);
    }
  });

  const DIALOG_DOC = {
    children: [
      { attributes: { command: "show-modal", commandfor: "d" }, tagName: "button" },
      { attributes: { id: "d" }, children: [{ tagName: "p" }], tagName: "dialog" },
    ],
    tagName: "div",
  };

  beforeEach(() => {
    resetWorkspaceWithTab();
    opened.length = 0;
  });

  test("show-modal opens the dialog; close closes only the one that is open", async () => {
    const { setActiveRegistry, tab } = await withRegistry(DIALOG_DOC);
    try {
      channels[0]!.deliver({
        command: "close",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      // Nothing is open, so a close names nothing.
      expect(opened).toEqual([]);
      channels[0]!.deliver({
        command: "show-modal",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened).toEqual([{ kind: "dialog", path: ["children", 1], tab: tab.id }]);
      tab.session.ui.openDialog = ["children", 1];
      channels[0]!.deliver({
        command: "request-close",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened.at(-1)).toEqual({ kind: "dialog", path: null, tab: tab.id });
    } finally {
      setActiveRegistry(null);
    }
  });

  test("an invoker click the popover record refuses is filed under Canvas, and the next message still runs", async () => {
    const { problems, resetNotifications } = await import("../src/services/notify");
    resetNotifications();
    const doc = {
      children: [
        { attributes: { popovertarget: "d" }, tagName: "button" },
        { attributes: { id: "d" }, children: [{ tagName: "p" }], tagName: "dialog" },
        { attributes: { id: "m", popover: "auto" }, tagName: "nav" },
      ],
      tagName: "div",
    };
    const { setActiveRegistry, tab } = await withRegistry(doc);
    try {
      // A path that names no popover: the record refuses with a RangeError.
      expect(() =>
        channels[0]!.deliver({
          action: "show",
          kind: "popoverTargetClick",
          targetPath: ["children", 1],
        }),
      ).not.toThrow();
      expect(problems.map((r) => r.source)).toEqual(["Canvas"]);
      expect(opened).toEqual([]);
      channels[0]!.deliver({
        command: "show-popover",
        kind: "commandTargetClick",
        targetPath: ["children", 2],
      });
      expect(opened).toEqual([{ kind: "popover", path: ["children", 2], tab: tab.id }]);
    } finally {
      setActiveRegistry(null);
      resetNotifications();
    }
  });

  test("a popover command lands on the popover verb, toggling against the model", async () => {
    const doc = {
      children: [
        { attributes: { command: "toggle-popover", commandfor: "m" }, tagName: "button" },
        { attributes: { id: "m", popover: "auto" }, tagName: "nav" },
      ],
      tagName: "div",
    };
    const { setActiveRegistry, tab } = await withRegistry(doc);
    try {
      channels[0]!.deliver({
        command: "toggle-popover",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened).toEqual([{ kind: "popover", path: ["children", 1], tab: tab.id }]);
      tab.session.ui.openPopover = ["children", 1];
      channels[0]!.deliver({
        command: "toggle-popover",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened.at(-1)).toEqual({ kind: "popover", path: null, tab: tab.id });
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a hide invoker closes its own target, not whichever popover is open", async () => {
    const doc = {
      children: [
        { attributes: { command: "hide-popover", commandfor: "a" }, tagName: "button" },
        { attributes: { id: "a", popover: "auto" }, tagName: "nav" },
        { attributes: { id: "b", popover: "auto" }, tagName: "nav" },
      ],
      tagName: "div",
    };
    const { setActiveRegistry, tab } = await withRegistry(doc);
    try {
      // B is showing; both spellings of "hide A" must leave it alone.
      tab.session.ui.openPopover = ["children", 2];
      channels[0]!.deliver({
        command: "hide-popover",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      channels[0]!.deliver({
        action: "hide",
        kind: "popoverTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened).toEqual([]);
      // The same verb aimed at the popover that IS open closes it.
      channels[0]!.deliver({
        command: "hide-popover",
        kind: "commandTargetClick",
        targetPath: ["children", 2],
      });
      expect(opened).toEqual([{ kind: "popover", path: null, tab: tab.id }]);
      channels[0]!.deliver({
        action: "hide",
        kind: "popoverTargetClick",
        targetPath: ["children", 2],
      });
      expect(opened.at(-1)).toEqual({ kind: "popover", path: null, tab: tab.id });
      expect(opened).toHaveLength(2);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("postPopoverOpen and postDialogOpen reach every editable frame showing the tab", async () => {
    const { setActiveRegistry, tab } = await withRegistry(DIALOG_DOC);
    try {
      const { postDialogOpen, postPopoverOpen } = await import("../src/canvas/iframe-host");
      postPopoverOpen(tab, ["children", 1]);
      postDialogOpen(tab, ["children", 1]);
      postDialogOpen({ id: "some-other-tab" }, ["children", 0]);
      const posts = channels[0]!.posts.filter(
        (m) => m["kind"] === "setPopoverOpen" || m["kind"] === "setDialogOpen",
      );
      expect(posts).toEqual([
        { kind: "setPopoverOpen", path: ["children", 1] },
        { kind: "setDialogOpen", path: ["children", 1] },
      ]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("an overlay path read off the reactive session crosses to the frame as plain data", async () => {
    const { setActiveRegistry, tab } = await withRegistry(DIALOG_DOC);
    try {
      const { postDialogOpen, postPopoverOpen } = await import("../src/canvas/iframe-host");
      // What the shell really holds: the path it stored on the tab, read back as a Proxy.
      tab.session.ui.openPopover = ["children", 1];
      tab.session.ui.openDialog = ["children", 1];
      const popoverPath = tab.session.ui.openPopover;
      const dialogPath = tab.session.ui.openDialog;
      expect(isReactive(popoverPath)).toBe(true);
      expect(isReactive(dialogPath)).toBe(true);
      channels[0]!.posts.length = 0;

      postPopoverOpen(tab, popoverPath);
      postDialogOpen(tab, dialogPath);
      const [popover] = postsOfKind(channels[0]!, "setPopoverOpen");
      const [dialog] = postsOfKind(channels[0]!, "setDialogOpen");
      expect(() => structuredClone(popover)).not.toThrow();
      expect(() => structuredClone(dialog)).not.toThrow();
      expect(popover?.path).toEqual(["children", 1]);
      expect(dialog?.path).toEqual(["children", 1]);

      // A render replaces the DOM, so it re-states both overlays, from the same reactive fields.
      const canvasEl = partOf(document, "iframe").parentElement!;
      await mountIframeCanvas(2, {}, canvasEl, null, tab.id);
      const render = postsOfKind(channels[0]!, "render").at(-1);
      expect(render?.gen).toBe(2);
      expect(() => structuredClone(render)).not.toThrow();
      expect(render?.popoverOpen).toEqual(["children", 1]);
      expect(render?.dialogOpen).toEqual(["children", 1]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a custom command is the document's own business", async () => {
    const { setActiveRegistry } = await withRegistry(DIALOG_DOC);
    try {
      channels[0]!.deliver({
        command: "--rate",
        kind: "commandTargetClick",
        targetPath: ["children", 1],
      });
      expect(opened).toEqual([]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a command aimed at the other kind of overlay is ignored, not thrown", async () => {
    // One dialog and one popover, so every built-in verb has a target of the WRONG kind to hit.
    const doc = {
      children: [
        { attributes: { id: "d" }, children: [{ tagName: "p" }], tagName: "dialog" },
        { attributes: { id: "m", popover: "auto" }, tagName: "nav" },
      ],
      tagName: "div",
    };
    const { setActiveRegistry, tab } = await withRegistry(doc);
    const DIALOG_PATH = ["children", 0];
    const POPOVER_PATH = ["children", 1];
    try {
      // Whichever overlay is showing, a mismatched click must neither open nor close anything: the
      // Record refuses a path of the wrong kind by THROWING, and that used to escape the listener.
      for (const command of ["show-popover", "toggle-popover", "hide-popover"]) {
        for (const open of [null, DIALOG_PATH, POPOVER_PATH]) {
          tab.session.ui.openPopover = open;
          tab.session.ui.openDialog = open;
          expect(() => {
            channels[0]!.deliver({ command, kind: "commandTargetClick", targetPath: DIALOG_PATH });
          }).not.toThrow();
        }
      }
      for (const command of ["show-modal", "close", "request-close"]) {
        for (const open of [null, DIALOG_PATH, POPOVER_PATH]) {
          tab.session.ui.openPopover = open;
          tab.session.ui.openDialog = open;
          expect(() => {
            channels[0]!.deliver({ command, kind: "commandTargetClick", targetPath: POPOVER_PATH });
          }).not.toThrow();
        }
      }
      expect(opened).toEqual([]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a popover verb in a document with no popover is ignored, not refused", async () => {
    // The record's `enablement` would refuse this one before its argument was ever read, which is a
    // Different throw with the same consequence. The kind check answers it first.
    const { setActiveRegistry } = await withRegistry(DIALOG_DOC);
    try {
      expect(() => {
        channels[0]!.deliver({
          command: "show-popover",
          kind: "commandTargetClick",
          targetPath: ["children", 1],
        });
      }).not.toThrow();
      expect(opened).toEqual([]);
    } finally {
      setActiveRegistry(null);
    }
  });

  test("a target path an edit has invalidated is ignored", async () => {
    const { setActiveRegistry } = await withRegistry(DIALOG_DOC);
    try {
      expect(() => {
        channels[0]!.deliver({
          command: "show-modal",
          kind: "commandTargetClick",
          targetPath: ["children", 7],
        });
      }).not.toThrow();
      expect(opened).toEqual([]);
    } finally {
      setActiveRegistry(null);
    }
  });
});
