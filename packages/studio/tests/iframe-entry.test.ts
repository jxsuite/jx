import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import { defineElement, documentStyleText, resetDocumentStyles } from "@jxsuite/runtime";
import { fakeChannelPair } from "../src/canvas/iframe-channel";
import type { FromRealm } from "../src/preview-realm/protocol";
import type { CanvasEnvelope } from "../src/canvas/iframe-channel";
import { flush } from "./harness";
import {
  bootCanvasIframe,
  bootFrame,
  layoutHitFor,
  startCanvasIframe,
} from "../src/canvas/iframe-entry";
import type { JxMutableNode } from "@jxsuite/schema/types";
import type {
  CanvasMode,
  IframeToParent,
  ParentToIframe,
  WireMapperCtx,
} from "../src/canvas/iframe-protocol";

const WIRE_CTX: WireMapperCtx = {
  canvasMode: "design",
  layoutWrapped: false,
  pageContentOffset: null,
  pageContentPrefix: null,
};

type RenderMsg = Extract<ParentToIframe, { kind: "render" }>;
type Ack<K extends IframeToParent["kind"]> = Extract<IframeToParent, { kind: K }>;

function renderMsg(
  gen: number,
  doc: JxMutableNode,
  shadowDoc: JxMutableNode = doc,
  extra: Partial<RenderMsg> = {},
): RenderMsg {
  return {
    colorScheme: null,
    doc,
    docBase: "http://localhost:3000/",
    gen,
    kind: "render",
    mapperCtx: WIRE_CTX,
    mode: "design",
    shadowDoc,
    siteStyle: null,
    ...extra,
  };
}

/** Every message of `kind` the frame posted, in order, each narrowed to that message's own shape. */
function acksOf<K extends IframeToParent["kind"]>(acks: IframeToParent[], kind: K): Ack<K>[] {
  return acks.filter((m): m is Ack<K> => m.kind === kind);
}

/** The first message of `kind` the frame posted, narrowed to that message's own shape. */
function findAck<K extends IframeToParent["kind"]>(
  acks: IframeToParent[],
  kind: K,
): Ack<K> | undefined {
  return acks.find((m): m is Ack<K> => m.kind === kind);
}

/** The first `<tag>` under `root`; throws rather than handing a test null. */
function rendered<K extends keyof HTMLElementTagNameMap>(
  root: ParentNode,
  tag: K,
): HTMLElementTagNameMap[K] {
  const found = root.querySelector(tag);
  if (!found) {
    throw new Error(`expected a <${tag}> in the rendered canvas`);
  }
  return found;
}

/** A `fetch` that answers through `answer`, with the global's own `preconnect` beside it. */
function fetchDouble(
  answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(answer, { preconnect: fetch.preconnect });
}

/** A document whose only child is a popover panel, as the runtime de-popovers it in the canvas. */
const POPOVER_DOC: JxMutableNode = {
  children: [{ attributes: { popover: "auto" }, children: ["Menu"], tagName: "nav" }],
  tagName: "div",
};

/** The panel element in the rendered container, whatever the container is. */
function panel(): HTMLElement | null {
  return document.querySelector("[data-jx-popover]");
}

/** A document whose only child is an open dialog, as the runtime de-links it in the canvas. */
const DIALOG_DOC: JxMutableNode = {
  children: [{ attributes: { open: "" }, children: ["Confirm"], tagName: "dialog" }],
  tagName: "div",
};

/** A dialog with a popover panel inside it: the two reveal rules at once. */
const BOTH_DOC: JxMutableNode = {
  children: [
    {
      attributes: { open: "" },
      children: [{ attributes: { popover: "auto" }, children: ["Menu"], tagName: "nav" }],
      tagName: "dialog",
    },
  ],
  tagName: "div",
};

/** The dialog element in the rendered container. */
function dialogEl(): HTMLElement | null {
  return document.querySelector("dialog");
}

let teardown: (() => void) | undefined;
afterEach(() => {
  teardown?.();
  teardown = undefined;
  document.body.innerHTML = "";
});

/** The frame's boot announcement, with the capabilities this build names (studio.md §4.5). */
const READY: IframeToParent = {
  capabilities: ["bindingDisplay", "rows", "bindingStatus", "tags"],
  kind: "ready",
};

describe("startCanvasIframe", () => {
  test("announces ready, renders a posted doc, and acks renderComplete", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");

    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();
    // The frame names what this build understands, so a host can tell an old frame from a broken one.
    expect(fromIframe).toEqual([READY]);

    pair.parent.post(
      renderMsg(1, { children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" }),
    );
    pair.flush(); // Deliver the render command into the entry.
    await flush(); // Let the async render settle.
    pair.flush(); // Deliver the renderComplete ack back to the parent.

    expect(container.querySelector("h1")?.dataset.jxPath).toBe('["children",0]');
    expect(fromIframe).toContainEqual({ gen: 1, kind: "renderComplete" });
  });

  test("setColorScheme flips the root attribute without a render", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    pair.parent.post({ kind: "setColorScheme", scheme: "dark" });
    pair.flush();
    expect(document.documentElement.dataset.colorScheme).toBe("dark");
    // No render was triggered — only the ready announcement crossed back.
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready"]);

    pair.parent.post({ kind: "setColorScheme", scheme: null });
    pair.flush();
    expect(document.documentElement.dataset.colorScheme).toBeUndefined();
  });

  test("setBindingDisplay flips the root attribute without a render, and a render carries it", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();
    const root = document.documentElement;

    pair.parent.post({ display: "names", kind: "setBindingDisplay" });
    pair.flush();
    expect(root.dataset.jxBindingDisplay).toBe("names");
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready"]);

    pair.parent.post({ display: "values", kind: "setBindingDisplay" });
    pair.flush();
    expect(root.dataset.jxBindingDisplay).toBeUndefined();

    // A render names the choice too, and one that names none draws values.
    pair.parent.post(renderMsg(1, { tagName: "div" }, undefined, { bindingDisplay: "names" }));
    pair.flush();
    expect(root.dataset.jxBindingDisplay).toBe("names");
    pair.parent.post(renderMsg(2, { tagName: "div" }));
    pair.flush();
    expect(root.dataset.jxBindingDisplay).toBeUndefined();
  });

  /*
   * The visible half of an axis-3 locale. `dir` is what makes an RTL preview actually mirror, and
   * `lang` is what `:lang()` and the font stack select on — and neither costs a render, because a
   * translation in Jx is a different file rather than a different rendering of this one.
   */
  test("setLocale writes lang and dir on the root, and clears both", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    pair.parent.post({ dir: "rtl", kind: "setLocale", locale: "ar" });
    pair.flush();
    expect(document.documentElement.getAttribute("lang")).toBe("ar");
    expect(document.documentElement.getAttribute("dir")).toBe("rtl");
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready"]);

    // Removed rather than blanked: `lang=""` is a document claiming to be in no language at all.
    pair.parent.post({ dir: "ltr", kind: "setLocale", locale: null });
    pair.flush();
    expect(document.documentElement.hasAttribute("lang")).toBe(false);
    expect(document.documentElement.hasAttribute("dir")).toBe(false);
  });

  // A frame that boots after the pane's locale was posted still draws the document's language.
  test("a render carries the language and applies it before drawing", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    const doc = { tagName: "p" };
    pair.parent.post(renderMsg(1, doc, doc, { locale: { dir: "rtl", locale: "ar" } }));
    pair.flush();
    expect(document.documentElement.getAttribute("lang")).toBe("ar");
    expect(document.documentElement.getAttribute("dir")).toBe("rtl");

    // A left-to-right language writes no `dir`, as the built page never does.
    pair.parent.post(renderMsg(2, doc, doc, { locale: { dir: "ltr", locale: "fr" } }));
    pair.flush();
    expect(document.documentElement.getAttribute("lang")).toBe("fr");
    expect(document.documentElement.hasAttribute("dir")).toBe(false);

    // A stale generation does not move it.
    pair.parent.post(renderMsg(1, doc, doc, { locale: { dir: "rtl", locale: "ar" } }));
    pair.flush();
    expect(document.documentElement.getAttribute("lang")).toBe("fr");

    pair.parent.post(renderMsg(3, { tagName: "p" }));
    pair.flush();
    expect(document.documentElement.hasAttribute("lang")).toBe(false);
  });

  // `canvas.html` boots `lang="en"`, and a project without locales must keep it.
  test("a render with no language restores the root the frame booted with", () => {
    document.documentElement.setAttribute("lang", "en");
    try {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const container = document.createElement("div");
      document.body.append(container);
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.flush();
      const doc = { tagName: "p" };
      pair.parent.post(renderMsg(1, doc, doc, { locale: { dir: "rtl", locale: "ar" } }));
      pair.flush();
      pair.parent.post(renderMsg(2, doc));
      pair.flush();
      expect(document.documentElement.getAttribute("lang")).toBe("en");
      expect(document.documentElement.hasAttribute("dir")).toBe(false);
    } finally {
      teardown?.();
      teardown = undefined;
      document.documentElement.removeAttribute("lang");
    }
  });

  test("the keymap message arms the forwarding, and only then", async () => {
    /* The frame's authority arrives from the host, and the gap before it is deliberate: an unarmed
       frame forwards NOTHING and `preventDefault`s nothing, because a frame that guessed would
       swallow a keystroke it cannot name — which is exactly how ⌘A came to do nothing twice over
       (see `canvas/iframe-keys.ts`). */
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    const chord = () =>
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, key: "z" });

    const before = chord();
    container.ownerDocument.body.dispatchEvent(before);
    pair.flush();
    expect(before.defaultPrevented).toBe(false);
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready"]);

    pair.parent.post({ chords: [{ chord: "mod+z", scope: "global" }], kind: "keymap", mac: false });
    pair.flush();

    const after = chord();
    container.ownerDocument.body.dispatchEvent(after);
    pair.flush();
    expect(after.defaultPrevented).toBe(true);
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready", "forwardKey"]);
  });

  test("siteStyleUpdate replaces the site-style sheet in place without a render", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    pair.parent.post({
      kind: "siteStyleUpdate",
      media: { "--dark": "(prefers-color-scheme: dark)" },
      siteStyle: { "--brand": "#0f0", "@--dark": { "--brand": "#111" } },
    });
    pair.flush();
    const css = document.head.querySelector("#jx-site-style")!.textContent!;
    expect(css).toContain(":root { --brand: #0f0 }");
    expect(css).toContain(':root:where([data-color-scheme="dark"]) { --brand: #111 }');
    // No render happened — only the ready announcement crossed back.
    expect(fromIframe.map((m) => m.kind)).toEqual(["ready"]);

    pair.parent.post({ kind: "siteStyleUpdate", media: {}, siteStyle: null });
    pair.flush();
    expect(document.head.querySelector("#jx-site-style")).toBeNull();
  });

  test("a render message applies its colorScheme to the root", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    const msg = renderMsg(1, { children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" });
    msg.colorScheme = "light";
    pair.parent.post(msg);
    pair.flush();
    await flush();
    expect(document.documentElement.dataset.colorScheme).toBe("light");
    delete document.documentElement.dataset.colorScheme;
  });

  test("posts a serialized dataScope right AFTER renderComplete (resolved $defs cross to the parent)", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");

    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.flush();

    // A doc with `state` → buildScope resolves it, and the entry threads the snapshot to the parent.
    const doc = {
      children: [{ children: ["Hi"], tagName: "h1" }],
      state: { title: "Home" },
      tagName: "div",
    };
    pair.parent.post(renderMsg(1, doc));
    pair.flush();
    await flush();
    pair.flush();

    const kinds = fromIframe.map((m) => m.kind);
    const doneIdx = kinds.indexOf("renderComplete");
    const scopeIdx = kinds.indexOf("dataScope");
    // Ordering: dataScope follows renderComplete (fills S.canvas.scope right after the render ack).
    expect(doneIdx).toBeGreaterThanOrEqual(0);
    expect(scopeIdx).toBeGreaterThan(doneIdx);
    const scopeMsg = findAck(fromIframe, "dataScope");
    expect(scopeMsg?.gen).toBe(1);
    // The resolved state value crossed as plain, structured-clone-safe data.
    expect(scopeMsg?.scope.title).toBe("Home");
  });

  test("re-posts dataScope when an async data source settles AFTER the render", async () => {
    // A bare-specifier $src resolves via the dev proxy: the runtime returns ref(null) immediately
    // And fills it when the /__jx_resolve__ fetch lands — i.e. AFTER renderComplete. The entry's
    // Reactive effect must then re-post an updated snapshot (else the explorer shows null forever).
    const realFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    globalThis.fetch = fetchDouble((input, init) => {
      if (String(input).includes("/__jx_resolve__")) {
        return gate.then(() => Response.json([{ title: "Kubota U35" }]));
      }
      return realFetch(input, init);
    });

    try {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const fromIframe: IframeToParent[] = [];
      pair.parent.onMessage((m) => fromIframe.push(m));
      const container = document.createElement("div");
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.flush();

      const doc = {
        children: [{ children: ["Hi"], tagName: "h1" }],
        state: { products: { $prototype: "Catalog", $src: "some-pkg/Catalog.class.json" } },
        tagName: "div",
      };
      pair.parent.post(renderMsg(1, doc));
      pair.flush();
      await flush();
      pair.flush();

      const scopes = () => acksOf(fromIframe, "dataScope");
      // First snapshot: the dev-proxy fetch hasn't landed, so the ref serializes to null.
      expect(scopes()).toHaveLength(1);
      expect(scopes()[0]!.scope.products).toBeNull();

      // The resolve lands → the ref fills → the tracked effect re-posts an updated snapshot.
      release();
      await flush();
      pair.flush();
      expect(scopes()).toHaveLength(2);
      expect(scopes()[1]!.gen).toBe(1);
      expect(scopes()[1]!.scope.products).toEqual([{ title: "Kubota U35" }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  /* The working language (studio.md §20.6) reaches the frame's own dev-proxy resolves through the
     render, and a render without it sends none: the setting is realm-wide, so the last render's
     language must not scope the next one's collections. */
  test("a render's working language rides every class the frame resolves", async () => {
    const realFetch = globalThis.fetch;
    const posted: string[] = [];
    globalThis.fetch = fetchDouble(async (input, init) => {
      if (String(input).includes("/__jx_resolve__")) {
        posted.push(String(init?.body));
        return Response.json([]);
      }
      return realFetch(input, init);
    });
    try {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const container = document.createElement("div");
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.flush();
      const doc = {
        state: { videos: { $prototype: "Catalog", $src: "some-pkg/Catalog.class.json" } },
        tagName: "div",
      };

      pair.parent.post(renderMsg(1, doc, doc, { workingLocale: "es" }));
      pair.flush();
      await flush();
      expect(posted).toHaveLength(1);
      expect(posted[0]).toContain('"$locale":"es"');

      pair.parent.post(renderMsg(2, doc));
      pair.flush();
      await flush();
      expect(posted).toHaveLength(2);
      expect(posted[1]).not.toContain("$locale");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("ignores a render with a stale (lower) generation", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    teardown = startCanvasIframe({ channel: pair.iframe, container });

    pair.parent.post(renderMsg(5, { children: ["new"], tagName: "section" }));
    pair.parent.post(renderMsg(2, { children: ["stale"], tagName: "article" }));
    pair.flush();
    await flush();
    pair.flush();

    expect(container.querySelector("article")).toBeNull(); // Stale gen 2 was dropped.
    expect(container.querySelector("section")?.textContent).toBe("new");
    expect(acks.filter((m) => m.kind === "renderComplete")).toEqual([
      { gen: 5, kind: "renderComplete" },
    ]);
  });

  test("reports renderError when the document cannot be rendered", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    teardown = startCanvasIframe({
      channel: pair.iframe,
      container: document.createElement("div"),
    });

    // A Function entry declaring both `body` and `$src` is refused while the scope is built. The
    // Failure has to be in the data: a real channel structured-clones the message, so a getter
    // That throws never leaves the sender.
    pair.parent.post(
      renderMsg(1, {
        state: { broken: { $prototype: "Function", $src: "./broken.js", body: "return 1" } },
        tagName: "div",
      }),
    );
    pair.flush();
    await flush();
    pair.flush();

    expect(acks.some((m) => m.kind === "renderError")).toBe(true);
  });

  test("answers a measure request with the matching node's geometry", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const fromIframe: IframeToParent[] = [];
    pair.parent.onMessage((m) => fromIframe.push(m));
    const container = document.createElement("div");
    document.body.append(container); // The measure handler queries the owning document.
    teardown = startCanvasIframe({ channel: pair.iframe, container });

    pair.parent.post(
      renderMsg(1, { children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" }),
    );
    pair.flush();
    await flush();

    pair.parent.post({ kind: "measure", paths: [["children", 0]], reqId: 42 });
    pair.flush(); // Deliver the measure into the iframe entry.
    pair.flush(); // Deliver the geometry reply back to the parent.

    const geo = fromIframe.find((m) => m.kind === "geometry");
    expect(geo).toMatchObject({ kind: "geometry", reqId: 42 });
    expect(findAck(fromIframe, "geometry")?.hits[0]?.path).toEqual(["children", 0]);
  });

  test("bootCanvasIframe wires a channel from the window and announces ready", () => {
    const posted: CanvasEnvelope<IframeToParent>[] = [];
    const win = {
      addEventListener: () => {},
      document: { body: document.createElement("div"), querySelector: () => null },
      location: { search: "?token=tok&parentOrigin=*" },
      parent: { postMessage: (m: CanvasEnvelope<IframeToParent>) => posted.push(m) },
      removeEventListener: () => {},
    };
    teardown = bootCanvasIframe(win);
    expect(posted).toEqual([{ "jx:canvas": "tok", payload: READY }]);
  });

  test("bootFrame boots the canvas, or the preview realm when the URL asks for it", () => {
    const posted: (CanvasEnvelope<IframeToParent> | CanvasEnvelope<FromRealm>)[] = [];
    const frame = (search: string) => ({
      addEventListener: () => {},
      customElements,
      document,
      location: { search },
      parent: {
        postMessage: (m: CanvasEnvelope<IframeToParent> | CanvasEnvelope<FromRealm>) => {
          posted.push(m);
        },
      },
      removeEventListener: () => {},
    });
    teardown = bootFrame(frame("?token=canvas&parentOrigin=*"));
    expect(posted).toEqual([{ "jx:canvas": "canvas", payload: READY }]);
    teardown();
    teardown = bootFrame(frame("?realm=preview&token=realm&parentOrigin=*"));
    // The realm announces itself with its own message, not the canvas's.
    expect(posted[1]).toEqual({ "jx:canvas": "realm", payload: { kind: "ready" } });
  });

  test("bootCanvasIframe warns and falls back to '*' when parentOrigin is absent", () => {
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const posted: CanvasEnvelope<IframeToParent>[] = [];
    const win = {
      addEventListener: () => {},
      document: { body: document.createElement("div"), querySelector: () => null },
      // No parentOrigin in the URL → the explicit "*" fallback fires + logs.
      location: { search: "?token=tok" },
      parent: { postMessage: (m: CanvasEnvelope<IframeToParent>) => posted.push(m) },
      removeEventListener: () => {},
    };
    try {
      teardown = bootCanvasIframe(win);
    } finally {
      console.warn = origWarn;
    }
    // Still announces ready (the channel works token-gated), and logged the loosened origin check.
    expect(posted).toEqual([{ "jx:canvas": "tok", payload: READY }]);
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]![0])).toContain("no parentOrigin");
  });
});

describe("startCanvasIframe: a surface specimen (studio.md §4.6)", () => {
  /** A list over a host scope member, as a surface document reads one. */
  const tree = (): JxMutableNode => ({
    children: [
      {
        $prototype: "Array",
        items: { $ref: "#/state/rows" },
        key: { $ref: "$map/item/key" },
        map: { tagName: "p", textContent: "${$map.item.text}" },
      },
    ],
    tagName: "div",
  });

  /**
   * Post a render and wait for the frame to acknowledge it: a specimen is imported on demand.
   *
   * The wait is on the ack under a wall-clock deadline, not a count of turns. A turn is two
   * zero-delay timers, a couple of milliseconds, so a count of 20 was a budget of about 40ms, and
   * the first specimen render in a process imports its module graph inside that budget. Fast on a
   * warm machine; on a slower one the ack arrived after the loop had given up and the assertions
   * read a canvas that had not been drawn.
   */
  async function draw(extra: Partial<RenderMsg>) {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(4, tree(), tree(), extra));
    const deadline = Date.now() + 2000;
    while (!findAck(acks, "renderComplete") && Date.now() < deadline) {
      pair.flush();
      await flush();
    }
    pair.flush();
    return { acks, container };
  }

  test("a render that names one is drawn with its scope, which the Data panel is sent", async () => {
    const { acks, container } = await draw({ specimen: { name: "panel-data", variant: null } });
    const lines = [...container.querySelectorAll("p")].map((line) => line.textContent);
    expect(lines).toContain('"Shipping the canvas"');
    expect(lines.length).toBe(8);
    const scope = acksOf(acks, "dataScope").at(-1)?.scope;
    expect(Object.keys(scope ?? {})).toContain("rows");
  });

  test("a render that names none is drawn with no scope, as it always was", async () => {
    const { container } = await draw({});
    // The list has nothing to read, so the canvas draws its template row and no value.
    expect(container.textContent).not.toContain("Shipping the canvas");
  });
});

describe("startCanvasIframe — patch", () => {
  /** A fresh doc per render: an h1 child the patches target by path `["children", 0]`. */
  const freshH1 = () => ({ children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" });

  test("a bound search input sends its committed text and path, never a password", async () => {
    const { acks, container, pair } = await bootRendered(1);
    const page = {
      tagName: "div",
      state: { q: "old" },
      children: [
        { tagName: "input", attributes: { type: "search" }, value: { $ref: "#/state/q" } },
        { tagName: "input", attributes: { type: "password" }, value: { $ref: "#/state/q" } },
        { tagName: "input", value: "unbound" },
      ],
    };
    pair.parent.post(renderMsg(2, page));
    pair.flush();
    await flush();
    pair.flush();
    const inputs = container.querySelectorAll("input");
    expect(inputs.length).toBe(3);
    // A real browser updates the value only when the editing host allows beforeinput.
    const typing = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data: "n",
      inputType: "insertText",
    });
    expect(rendered(container, "input").dispatchEvent(typing)).toBe(true);
    for (const input of inputs) {
      input.value = "new";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    pair.flush();
    expect(acksOf(acks, "stateInput")).toHaveLength(0);
    for (const input of inputs) {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    pair.flush();
    expect(acksOf(acks, "stateInput")).toEqual([
      { gen: 2, kind: "stateInput", path: ["children", 0], value: "new" },
    ]);
  });

  test("an input the document did not draw sends nothing when it commits", async () => {
    // Layout chrome and a component's own internals carry no path, so no binding can be looked up.
    const { acks, container, pair } = await bootRendered(1);
    const input = document.createElement("input");
    input.value = "typed";
    container.append(input);
    input.dispatchEvent(new Event("change", { bubbles: true }));
    pair.flush();
    expect(acksOf(acks, "stateInput")).toHaveLength(0);
  });

  /** Boot the iframe and land a render at `gen` so the shadow doc + DOM are ready to patch. */
  async function bootRendered(gen: number): Promise<{
    acks: IframeToParent[];
    container: HTMLElement;
    pair: ReturnType<typeof fakeChannelPair<ParentToIframe, IframeToParent>>;
  }> {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    // The render doc and the shadow doc are independent clones (as the host posts them), so folding a
    // Patch into the shadow never mutates the render tree.
    pair.parent.post(renderMsg(gen, freshH1(), freshH1()));
    pair.flush();
    await flush();
    pair.flush();
    return { acks, container, pair };
  }

  describe("an entry's fields, posted in place (studio.md §22.5)", () => {
    /** A page drawing its entry's title, rendered with the entry as live state. */
    function entryPage(): JxMutableNode {
      return {
        children: [{ tagName: "h1", textContent: "${state.entry.data.title}" }],
        state: { entry: { data: { title: "Spring" } } },
        tagName: "article",
      };
    }

    async function bootEntry(extra: Partial<RenderMsg>) {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const acks: IframeToParent[] = [];
      pair.parent.onMessage((m) => acks.push(m));
      const container = document.createElement("div");
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.parent.post(renderMsg(2, entryPage(), entryPage(), extra));
      pair.flush();
      await flush();
      pair.flush();
      return { acks, container, pair };
    }

    test("replace the render's entry state, and every binding that reads it follows", async () => {
      const { acks, container, pair } = await bootEntry({ entryRoot: "entry" });
      expect(rendered(container, "h1").textContent).toBe("Spring");
      acks.length = 0;
      pair.parent.post({ gen: 2, kind: "entryState", value: { data: { title: "Summer" } } });
      pair.flush();
      await flush();
      pair.flush();
      expect(rendered(container, "h1").textContent).toBe("Summer");
      expect(acks).toContainEqual({ gen: 2, kind: "patchComplete" });
    });

    test("a render that draws no live entry, or a stale one, refuses so the host redraws", async () => {
      const { acks, pair } = await bootEntry({});
      acks.length = 0;
      pair.parent.post({ gen: 2, kind: "entryState", value: { data: {} } });
      pair.flush();
      pair.flush();
      expect(acks).toContainEqual({ gen: 2, kind: "patchError", message: "entry-state-not-live" });
      pair.parent.post({ gen: 1, kind: "entryState", value: { data: {} } });
      pair.flush();
      pair.flush();
      expect(acks).toContainEqual({ gen: 1, kind: "patchError", message: "entry-state-not-live" });
    });
  });

  test("a render adopts the document format's caret vocabulary", async () => {
    // Which tags hold a caret depends on the document: markdown's blockquote holds paragraphs, so
    // The caret belongs in the <p> inside it, while a native document's may hold text directly.
    const { container, pair } = await bootRendered(3);
    const { isEditableBlock, setEditableVerdicts } = await import("../src/editor/inline-edit");
    const quote = document.createElement("blockquote");

    // The boot render carried no verdicts, so the built-in vocabulary answers.
    expect(isEditableBlock(quote)).toBe(true);

    pair.parent.post({
      ...renderMsg(4, freshH1(), freshH1()),
      editableTags: { a: false, blockquote: false },
    });
    pair.flush();
    await flush();

    expect(isEditableBlock(quote)).toBe(false);
    expect(isEditableBlock(document.createElement("a"))).toBe(false);
    // A tag the format never mentions still falls back to the built-in vocabulary.
    expect(isEditableBlock(document.createElement("figcaption"))).toBe(true);
    expect(container).toBeTruthy();
    setEditableVerdicts(null);
  });

  test("a render adopts the format's inline vocabulary for a paste into a block", async () => {
    // A format without <strong> keeps a pasted bold as text: the block holds the format's tags.
    const { acks, container, pair } = await bootRendered(3);
    const { caretInto } = await import("./harness");
    const { setInlineVocabulary } = await import("../src/editor/inline-edit");
    document.body.append(container);
    pair.parent.post({ ...renderMsg(4, freshH1(), freshH1()), inlineTags: ["em"] });
    pair.flush();
    await flush();
    acks.length = 0;

    const h1 = rendered(container, "h1");
    caretInto(h1, 1);
    pair.flush();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        getData: (type: string) =>
          type === "text/html" ? "<b>bold</b> <i>it</i>" : type === "text/plain" ? "bold it" : "",
      },
    });
    try {
      h1.dispatchEvent(paste);
      expect(h1.querySelector("strong")).toBeNull();
      expect(h1.querySelector("em")?.textContent).toBe("it");
    } finally {
      setInlineVocabulary(null);
    }
  });

  test("a render with no format verdicts resets to the built-in vocabulary", async () => {
    const { pair } = await bootRendered(3);
    const { isEditableBlock } = await import("../src/editor/inline-edit");
    pair.parent.post({
      ...renderMsg(4, freshH1(), freshH1()),
      editableTags: { blockquote: false },
    });
    pair.flush();
    await flush();
    expect(isEditableBlock(document.createElement("blockquote"))).toBe(false);

    // Switching to a document with no format class must not leave the previous one's verdicts.
    pair.parent.post(renderMsg(5, freshH1(), freshH1()));
    pair.flush();
    await flush();
    expect(isEditableBlock(document.createElement("blockquote"))).toBe(true);
  });

  test("an ECHOED patch leaves the caret's own block alone", async () => {
    // The regression that would make the whole feature unusable: a rich commit emits
    // `set-key children` at the ACTIVE path. `children` is not an in-place key, so the disturbance
    // Check would tear the block down on the caret's OWN idle tick — committing again on the way
    // Out and re-entering the commit→patch cycle. The caret vanished every time you paused typing.
    const { acks, container, pair } = await bootRendered(3);
    const { caretInto } = await import("./harness");
    const { getActivePath, isEditing } = await import("../src/editor/inline-edit");
    // The caret needs a connected tree: bootRendered leaves the container detached.
    document.body.append(container);
    const h1 = rendered(container, "h1");

    caretInto(h1, 1);
    pair.flush(); // Drain the activation posts before observing the patch round-trip.
    expect(isEditing()).toBe(true);
    const pathBefore = getActivePath();
    acks.length = 0;

    pair.parent.post({
      echoPaths: [["children", 0]],
      forwardOps: [{ key: "children", op: "set-key", path: ["children", 0], value: ["Hi there"] }],
      gen: 3,
      kind: "patch",
    });
    pair.flush(); // Deliver the patch…
    pair.flush(); // …then its acknowledgement back.

    expect(isEditing()).toBe(true);
    expect(getActivePath()).toEqual(pathBefore);
    expect(acks.some((m) => m.kind === "patchComplete")).toBe(true);
    // Nothing forced a commit out of the block via a spurious teardown.
    expect(acks.some((m) => m.kind === "editEnd")).toBe(false);
  });

  describe("a patch that redraws the caret's own bound block (studio.md §4.5)", () => {
    const BOUND = "${state.title}";
    const boundDoc = (): JxMutableNode => ({
      children: [{ tagName: "h1", textContent: BOUND }],
      state: { title: "Spring" },
      tagName: "div",
    });

    /** A frame showing {@link boundDoc}, the caret after the heading's chip, and "Q" typed there. */
    async function typedAfterChip() {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const acks: IframeToParent[] = [];
      pair.parent.onMessage((m) => acks.push(m));
      const container = document.createElement("div");
      document.body.append(container);
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      // The host posts the document prepared for editing, and the raw one as the shadow.
      const { prepareForEditMode } = await import("../src/utils/edit-display");
      const prepared = prepareForEditMode(boundDoc());
      pair.parent.post(renderMsg(3, prepared, boundDoc()));
      pair.flush();
      await flush();
      pair.flush();
      const { caretAt } = await import("./harness");
      const h1 = rendered(container, "h1");
      caretAt(h1, 1);
      h1.append("Q");
      pair.flush();
      return { acks, container, h1, pair };
    }

    const undo: Extract<ParentToIframe, { kind: "patch" }> = {
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 0], value: BOUND }],
      gen: 3,
      kind: "patch",
    };

    test("an undo is not answered by committing what the block still shows", async () => {
      const { acks, container, h1, pair } = await typedAfterChip();
      // The idle tick committed the typing, and its echo told the frame the document holds it.
      pair.parent.post({
        echoPaths: [["children", 0]],
        forwardOps: [
          { key: "textContent", op: "set-key", path: ["children", 0], value: `${BOUND}Q` },
        ],
        gen: 3,
        kind: "patch",
      });
      pair.flush();
      pair.flush();
      acks.length = 0;

      pair.parent.post(undo);
      pair.flush();
      pair.flush();
      // The heading was drawn again from the document: a new element, the chip alone.
      const next = rendered(container, "h1");
      expect(next).not.toBe(h1);
      expect(next.textContent).toBe("Spring");
      expect(acks.some((m) => m.kind === "patchComplete")).toBe(true);
      // And nothing wrote `…Q` back: the session was released, not committed.
      expect(acks.filter((m) => m.kind === "editCommit")).toEqual([]);
      expect(acks.some((m) => m.kind === "editEnd")).toBe(true);
    });

    test("typing the document has not seen is committed before the block is redrawn", async () => {
      const { acks, pair } = await typedAfterChip();
      acks.length = 0;
      // No echo this time: the frame's document still holds the bare binding.
      pair.parent.post(undo);
      pair.flush();
      pair.flush();
      const commits = acks.filter((m) => m.kind === "editCommit");
      expect(commits).toHaveLength(1);
      expect(commits[0]).toMatchObject({ path: ["children", 0], textContent: `${BOUND}Q` });
    });
  });

  describe("a whole render under a live session", () => {
    const twoDoc = (): JxMutableNode => ({
      children: [
        { tagName: "p", textContent: "Removed block" },
        { tagName: "p", textContent: "Second plain" },
      ],
      tagName: "div",
    });
    /** After a merge took the first block away: the second now sits at the first one's index. */
    const mergedDoc = (): JxMutableNode => ({
      children: [{ tagName: "p", textContent: "Second plain" }],
      tagName: "div",
    });

    /** A frame showing {@link twoDoc} with the caret in its first paragraph. */
    async function caretInFirst() {
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const acks: IframeToParent[] = [];
      pair.parent.onMessage((m) => acks.push(m));
      const container = document.createElement("div");
      document.body.append(container);
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.parent.post(renderMsg(3, twoDoc()));
      pair.flush();
      await flush();
      pair.flush();
      const { caretInto } = await import("./harness");
      const first = rendered(container, "p");
      caretInto(first, 3);
      pair.flush();
      expect(acks.some((m) => m.kind === "editStart")).toBe(true);
      acks.length = 0;
      return { acks, container, first, pair };
    }

    test("a block that holds nothing new is released, never committed at a path that has moved", async () => {
      const { acks, pair } = await caretInFirst();
      // The document changed under the session and the canvas is drawn whole: what the block
      // Shows is what the OLD document held at its path, which is another block's place now.
      pair.parent.post(renderMsg(4, mergedDoc()));
      pair.flush();
      await flush();
      pair.flush();
      expect(acks.filter((m) => m.kind === "editCommit")).toEqual([]);
      expect(acks.some((m) => m.kind === "editEnd")).toBe(true);
      expect(acks.some((m) => m.kind === "renderComplete")).toBe(true);
    });

    test("typing the document has not seen is still committed first", async () => {
      const { acks, first, pair } = await caretInFirst();
      first.append(" typed");
      pair.parent.post(renderMsg(4, twoDoc()));
      pair.flush();
      await flush();
      pair.flush();
      expect(acks.filter((m) => m.kind === "editCommit")).toEqual([
        {
          children: null,
          kind: "editCommit",
          path: ["children", 0],
          textContent: "Removed block typed",
        },
      ]);
    });
  });

  test("a render in an editing mode stamps what each inline element holds besides content", async () => {
    const doc = (): JxMutableNode => ({
      children: [
        {
          children: [
            "See ",
            { attributes: { class: "hl" }, tagName: "span", textContent: "here" },
            { tagName: "em", textContent: "plain" },
          ],
          tagName: "p",
        },
      ],
      tagName: "div",
    });
    for (const [mode, kept] of [
      ["edit", '{"attributes":{"class":"hl"}}'],
      ["design", '{"attributes":{"class":"hl"}}'],
      ["git-diff", null],
    ] as const) {
      teardown?.();
      document.body.innerHTML = "";
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const container = document.createElement("div");
      document.body.append(container);
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.parent.post(renderMsg(3, doc(), doc(), { mode }));
      pair.flush();
      await flush();
      pair.flush();
      expect(rendered(container, "span").dataset.jxKeep ?? null).toBe(kept);
      expect(rendered(container, "em").dataset.jxKeep).toBeUndefined();
    }
  });

  test("an echoed op updates the shadow doc even though its DOM is skipped", async () => {
    const { acks, container, pair } = await bootRendered(3);
    const { caretInto } = await import("./harness");
    document.body.append(container);
    const h1 = rendered(container, "h1");
    caretInto(h1, 1);
    h1.textContent = "Typed by hand"; // What the caret produced.
    pair.flush();
    acks.length = 0;

    pair.parent.post({
      echoPaths: [["children", 0]],
      forwardOps: [
        { key: "textContent", op: "set-key", path: ["children", 0], value: "Typed by hand" },
      ],
      gen: 3,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    expect(acks.some((m) => m.kind === "patchComplete")).toBe(true);
    // The DOM the user typed was not rewritten by the patcher.
    expect(rendered(container, "h1").textContent).toBe("Typed by hand");
  });

  test("applies a value-carrying patch in place and acks patchComplete", async () => {
    const { acks, container, pair } = await bootRendered(1);
    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 0], value: "Edited" }],
      gen: 1,
      kind: "patch",
    });
    pair.flush(); // Deliver the patch into the entry (applied synchronously).
    pair.flush(); // Deliver the patchComplete ack back to the parent.

    expect(rendered(container, "h1").textContent).toBe("Edited");
    expect(acks).toContainEqual({ gen: 1, kind: "patchComplete" });
  });

  test("ESCALATES a patch whose generation is older than the rendered one, rather than dropping it", async () => {
    /* It used to `return` in silence, and "a newer full render already supersedes this edit" was
       only true while the generation could have come from no stage but this frame's own. It could:
       `postPatchToHosts` took ONE number and fanned it to every host rendering the tab, so a
       document displayed in two panes meant the stage with the higher `renderedGen` stopped
       applying patches with a wrong picture on screen and not one counter moving. The parent
       resolves the generation per host now, so reaching here is a real escalation — the DOM is
       still left alone, but the parent is told and repaints. */
    const { acks, container, pair } = await bootRendered(5);
    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 0], value: "Stale" }],
      gen: 3,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    expect(rendered(container, "h1").textContent).toBe("Hi"); // Unchanged.
    expect(acks).toContainEqual({ gen: 3, kind: "patchError", message: "patch-behind-render" });
    expect(acks.some((m) => m.kind === "patchComplete")).toBe(false);
  });

  test("reports patchError when the patch is ahead of the rendered generation", async () => {
    const { acks, pair } = await bootRendered(1);
    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 0], value: "x" }],
      gen: 2,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    expect(acks).toContainEqual({ gen: 2, kind: "patchError", message: "patch-ahead-of-render" });
  });

  test("reports patchError for a patch that arrives before any render", () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    teardown = startCanvasIframe({
      channel: pair.iframe,
      container: document.createElement("div"),
    });

    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 0], value: "x" }],
      gen: 0,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    expect(acks).toContainEqual({ gen: 0, kind: "patchError", message: "patch-ahead-of-render" });
  });

  test("reports patchError (with the thrown reason) when an op can't be applied surgically", async () => {
    const { acks, pair } = await bootRendered(1);
    // A forward op targeting a path absent from the shadow doc — the fold throws, the iframe reports it.
    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 9], value: "x" }],
      gen: 1,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    const err = findAck(acks, "patchError");
    expect(err?.gen).toBe(1);
    expect(err?.message).toMatch(/doc-op-node-not-found/);
  });

  test("applies a tag-change (set-key tagName) as a surgical subtree re-render", async () => {
    const { acks, container, pair } = await bootRendered(1);
    pair.parent.post({
      forwardOps: [{ key: "tagName", op: "set-key", path: ["children", 0], value: "h2" }],
      gen: 1,
      kind: "patch",
    });
    pair.flush();
    pair.flush();

    // The h1 was re-rendered in place as an h2 (Phase 3b-2), not escalated.
    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector("h2")?.textContent).toBe("Hi");
    expect(acks).toContainEqual({ gen: 1, kind: "patchComplete" });
  });

  describe("a `$props` edit on a component instance (§4.1)", () => {
    const INSTANCE_PATH = ["children", 0];
    let cardCount = 0;

    /** Let the instance's async connectedCallback finish. */
    const settle = () =>
      new Promise((resolve) => {
        setTimeout(resolve, 40);
      });

    /** A page holding one instance of `tagName` labelled "First", with one slotted paragraph. */
    const cardPage = (tagName: string): JxMutableNode => ({
      children: [
        {
          $props: { label: "First" },
          children: [{ tagName: "p", textContent: "slotted" }],
          tagName,
        },
      ],
      tagName: "div",
    });

    /** The element the frame stamped with the instance's path; throws rather than handing back null. */
    function cardIn(container: HTMLElement): HTMLElement {
      const found = container.querySelector<HTMLElement>(
        `[data-jx-path='${JSON.stringify(INSTANCE_PATH)}']`,
      );
      if (!found) {
        throw new Error("expected the component instance in the rendered canvas");
      }
      return found;
    }

    /**
     * Define a component drawing its `label` prop in an `h3`, under a tag no other test registered,
     * and land a render of a page holding one instance of it. The container is CONNECTED, unlike
     * `bootRendered`'s: a custom element runs its definition only once it is in a document.
     */
    async function bootCard(): Promise<Awaited<ReturnType<typeof bootRendered>>> {
      cardCount += 1;
      const tagName = `entry-patch-card-${cardCount}`;
      await defineElement({
        children: [{ tagName: "h3", textContent: "${state.label}" }, { tagName: "slot" }],
        state: { label: "Default" },
        tagName,
      });
      const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
      const acks: IframeToParent[] = [];
      pair.parent.onMessage((m) => acks.push(m));
      const container = document.createElement("div");
      document.body.append(container);
      teardown = startCanvasIframe({ channel: pair.iframe, container });
      pair.parent.post(renderMsg(1, cardPage(tagName), cardPage(tagName)));
      pair.flush();
      await flush();
      await settle();
      pair.flush();
      acks.length = 0;
      return { acks, container, pair };
    }

    test("with no redrawPaths, the patch is written into the live instance", async () => {
      const { acks, container, pair } = await bootCard();
      const host = cardIn(container);
      expect(host.querySelector("h3")?.textContent).toBe("First");

      pair.parent.post({
        forwardOps: [
          { key: "$props", op: "set-key", path: INSTANCE_PATH, value: { label: "Second" } },
        ],
        gen: 1,
        kind: "patch",
      });
      pair.flush();
      await settle();
      pair.flush();

      expect(cardIn(container)).toBe(host);
      expect(host.querySelector("h3")?.textContent).toBe("Second");
      expect(acks).toContainEqual({ gen: 1, kind: "patchComplete" });
    });

    test("redrawPaths naming the instance reaches the patcher, which draws it again", async () => {
      const { acks, container, pair } = await bootCard();
      const host = cardIn(container);
      expect(host.querySelector("h3")?.textContent).toBe("First");

      pair.parent.post({
        forwardOps: [
          { key: "$props", op: "set-key", path: INSTANCE_PATH, value: { label: "Second" } },
        ],
        gen: 1,
        kind: "patch",
        redrawPaths: [INSTANCE_PATH],
      });
      pair.flush();
      await settle();
      pair.flush();

      const redrawn = cardIn(container);
      expect(redrawn).not.toBe(host);
      expect(host.isConnected).toBe(false);
      expect(redrawn.querySelector("h3")?.textContent).toBe("Second");
      expect(acks).toContainEqual({ gen: 1, kind: "patchComplete" });
    });
  });
});

describe("startCanvasIframe — cross-frame drag (Phase 4c)", () => {
  const freshH1 = () => ({ children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" });

  async function bootRendered(gen: number) {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(gen, freshH1(), freshH1()));
    pair.flush();
    await flush();
    pair.flush();
    return { acks, container, pair };
  }

  // Happy-dom's elementFromPoint returns null (no layout), so resolveDropTarget can't find a target
  // Here — the preview is therefore null. This test proves the MESSAGE FLOW + the seq/gen tagging,
  // Not the geometry (the non-null placement math is proven in iframe-drop.test.ts; the real
  // Point-resolution is CDP-only).
  test("dragStart→dragMove→dragOver and drop→dropResult carry the session dragSeq + gen", async () => {
    const { acks, pair } = await bootRendered(7);
    acks.length = 0;

    pair.parent.post({ dragSeq: 3, gen: 7, kind: "dragStart", src: { type: "block" } });
    pair.parent.post({ cursor: { x: 5, y: 5 }, dragSeq: 3, kind: "dragMove" });
    pair.flush();
    pair.flush();

    const over = acks.find((m) => m.kind === "dragOver");
    expect(over).toEqual({ dragSeq: 3, gen: 7, kind: "dragOver", preview: null });

    pair.parent.post({ cursor: { x: 5, y: 5 }, dragSeq: 3, kind: "drop" });
    pair.flush();
    pair.flush();

    const result = acks.find((m) => m.kind === "dropResult");
    expect(result).toEqual({
      dragSeq: 3,
      gen: 7,
      instruction: null,
      kind: "dropResult",
      targetPath: null,
    });
  });

  test("dragMove before any dragStart posts a null preview (no retained source)", async () => {
    const { acks, pair } = await bootRendered(1);
    acks.length = 0;
    pair.parent.post({ cursor: { x: 1, y: 1 }, dragSeq: 9, kind: "dragMove" });
    pair.flush();
    pair.flush();
    expect(acks.find((m) => m.kind === "dragOver")).toEqual({
      dragSeq: 9,
      gen: -1,
      kind: "dragOver",
      preview: null,
    });
  });

  test("dragEnd forgets the session: a later dragMove posts a null preview (no over-fire)", async () => {
    const { acks, pair } = await bootRendered(7);
    pair.parent.post({ dragSeq: 3, gen: 7, kind: "dragStart", src: { type: "block" } });
    pair.parent.post({ dragSeq: 3, kind: "dragEnd" });
    pair.flush();
    acks.length = 0;
    pair.parent.post({ cursor: { x: 5, y: 5 }, dragSeq: 3, kind: "dragMove" });
    pair.flush();
    pair.flush();
    // Session forgotten → dragSrc + dragGen cleared, so the preview is null and gen resets to -1.
    expect(acks.find((m) => m.kind === "dragOver")).toEqual({
      dragSeq: 3,
      gen: -1,
      kind: "dragOver",
      preview: null,
    });
  });

  test("dragCancel also forgets the session (same teardown as dragEnd)", async () => {
    const { acks, pair } = await bootRendered(7);
    pair.parent.post({ dragSeq: 4, gen: 7, kind: "dragStart", src: { type: "block" } });
    pair.parent.post({ dragSeq: 4, kind: "dragCancel" });
    pair.flush();
    acks.length = 0;
    pair.parent.post({ cursor: { x: 5, y: 5 }, dragSeq: 4, kind: "dragMove" });
    pair.flush();
    pair.flush();
    expect(findAck(acks, "dragOver")?.preview).toBeNull();
  });

  // ─── Native drag routing: Chromium delivers dragover/drop to the frame under the cursor, so a
  // Parent-originated drag over the canvas arrives here as NATIVE events, not dragMove messages.
  test("a NATIVE dragover with a live session preventDefaults and posts a cursor-carrying dragOver", async () => {
    const { acks, pair } = await bootRendered(7);
    pair.parent.post({ dragSeq: 6, gen: 7, kind: "dragStart", src: { type: "block" } });
    pair.flush();
    acks.length = 0;
    const ev = new MouseEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientX: 5,
      clientY: 5,
    });
    document.dispatchEvent(ev);
    pair.flush();
    // Accepted (no "not allowed" cursor) + the preview posted from OUR viewport coords, cursor
    // Included so the parent can keep its ghost tracking (it sees no dragover of its own).
    expect(ev.defaultPrevented).toBe(true);
    expect(acks.find((m) => m.kind === "dragOver")).toEqual({
      cursor: { x: 5, y: 5 },
      dragSeq: 6,
      gen: 7,
      kind: "dragOver",
      preview: null,
    });
  });

  test("a NATIVE drop posts the authoritative dropResult and ends the session", async () => {
    const { acks, pair } = await bootRendered(7);
    pair.parent.post({ dragSeq: 6, gen: 7, kind: "dragStart", src: { type: "block" } });
    pair.flush();
    acks.length = 0;
    const drop = new MouseEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: 5,
      clientY: 5,
    });
    document.dispatchEvent(drop);
    pair.flush();
    expect(drop.defaultPrevented).toBe(true);
    expect(acks.find((m) => m.kind === "dropResult")).toEqual({
      dragSeq: 6,
      gen: 7,
      instruction: null,
      kind: "dropResult",
      targetPath: null,
    });
    // The session ended with the drop: a later native dragover is unclaimed (not accepted).
    acks.length = 0;
    const after = new MouseEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientX: 5,
      clientY: 5,
    });
    document.dispatchEvent(after);
    pair.flush();
    expect(after.defaultPrevented).toBe(false);
    expect(acks.find((m) => m.kind === "dragOver")).toBeUndefined();
  });

  test("a NATIVE dragover with NO session posts nativeDragEnter once per throttle window", async () => {
    const { acks, pair } = await bootRendered(7);
    acks.length = 0;
    const fire = () => {
      const ev = new MouseEvent("dragover", {
        bubbles: true,
        cancelable: true,
        clientX: 5,
        clientY: 5,
      });
      document.dispatchEvent(ev);
      return ev;
    };
    const first = fire();
    fire();
    pair.flush();
    // Unclaimed stream: never accepted (an OS file drag must keep the browser's default), and the
    // Crossing announced exactly once within the throttle window (dragover re-fires ~350ms).
    expect(first.defaultPrevented).toBe(false);
    expect(acks.filter((m) => m.kind === "nativeDragEnter")).toHaveLength(1);
  });

  test("a dragMove landing in the top edge band arms auto-scroll without throwing", async () => {
    // Auto-scroll's rAF/scrollBy body is CDP-only (happy-dom has no layout/scroll); here we only
    // Prove arming the loop from a band cursor is safe and still posts the dragOver preview.
    const { acks, pair } = await bootRendered(7);
    pair.parent.post({ dragSeq: 5, gen: 7, kind: "dragStart", src: { type: "block" } });
    acks.length = 0;
    pair.parent.post({ cursor: { x: 5, y: 2 }, dragSeq: 5, kind: "dragMove" });
    pair.flush();
    pair.flush();
    expect(acks.find((m) => m.kind === "dragOver")).toBeTruthy();
    // Stop the armed loop by ending the session (teardown also cancels it).
    pair.parent.post({ dragSeq: 5, kind: "dragEnd" });
    pair.flush();
  });

  /**
   * Drive the self-sustaining auto-scroll TICK deterministically: capture the rAF callback and make
   * `scrollBy` actually advance `scrollY` so the tick proceeds PAST the extent-reached guard and
   * re-posts a dragOver, then re-arms. Covers the tick's post-scroll body without a real layout (it
   * is otherwise CDP-only).
   */
  test("the auto-scroll tick re-posts dragOver and self-sustains while held in a band", async () => {
    const win = window;
    const origRaf = win.requestAnimationFrame;
    const origCancel = win.cancelAnimationFrame;
    const origScrollBy = win.scrollBy;
    const rafCbs: (() => void)[] = [];
    win.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafCbs.push(() => cb(performance.now()));
      return rafCbs.length;
    };
    win.cancelAnimationFrame = () => {};
    let scrollY = 0;
    Object.defineProperty(win, "scrollY", { configurable: true, get: () => scrollY });
    // `scrollBy` is overloaded (options or x/y); the frame's auto-scroll calls the x/y form.
    Object.defineProperty(win, "scrollBy", {
      configurable: true,
      value: (_x: number, y: number) => {
        scrollY += y;
      },
      writable: true,
    });
    Object.defineProperty(win, "innerHeight", { configurable: true, value: 800 });

    try {
      const { acks, pair } = await bootRendered(7);
      // Discard the frame the idle watcher armed at boot, so `rafCbs` holds only the
      // Auto-scroll loop's own tick (the quiescence watcher is a separate rAF client).
      rafCbs.length = 0;
      pair.parent.post({ dragSeq: 8, gen: 7, kind: "dragStart", src: { type: "block" } });
      // A bottom-band cursor (y near innerHeight) arms the loop and queues the first rAF.
      pair.parent.post({ cursor: { x: 5, y: 790 }, dragSeq: 8, kind: "dragMove" });
      pair.flush();
      acks.length = 0;
      // Fire the queued tick: scrollBy advances scrollY (≠ before), so it re-posts + re-arms.
      expect(rafCbs).toHaveLength(1);
      rafCbs.shift()!();
      pair.flush();
      expect(acks.find((m) => m.kind === "dragOver")).toBeTruthy();
      // The loop re-armed (still in the band); fire once more to exercise the self-sustain edge.
      expect(rafCbs).toHaveLength(1);
      rafCbs.shift()!();
      pair.flush();
      pair.parent.post({ dragSeq: 8, kind: "dragEnd" });
      pair.flush();
    } finally {
      win.requestAnimationFrame = origRaf;
      win.cancelAnimationFrame = origCancel;
      win.scrollBy = origScrollBy;
    }
  });
});

// ─── Live expression eval (M6): evalExpr → evalResult against the LIVE scope ────

describe("startCanvasIframe — live expression eval (M6)", () => {
  async function bootWithState(gen: number, doc: JxMutableNode) {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(gen, doc));
    pair.flush();
    await flush();
    pair.flush();
    return { acks, pair };
  }

  const evalResults = (acks: IframeToParent[]) => acksOf(acks, "evalResult");

  test("evaluates against the live resolved scope and replies with formatted per-node values", async () => {
    const doc = {
      children: [{ children: ["Hi"], tagName: "h1" }],
      state: { count: 40 },
      tagName: "div",
    };
    const { acks, pair } = await bootWithState(1, doc);
    acks.length = 0;

    pair.parent.post({
      contextPath: null,
      exprs: [{ id: "sum", node: { operator: "+", target: { $ref: "#/state/count" }, value: 2 } }],
      gen: 1,
      kind: "evalExpr",
      reqId: 7,
    });
    pair.flush(); // Deliver the request into the entry.
    pair.flush(); // Deliver the reply back to the parent.

    const [reply] = evalResults(acks);
    expect(reply).toMatchObject({ gen: 1, kind: "evalResult", reqId: 7 });
    expect(reply!.results).toHaveLength(1);
    const values = new Map(reply!.results[0]!.values);
    expect(values.get("")).toBe("42");
    expect(values.get("target")).toBe("40");
  });

  test("a stale-gen request gets an EMPTY reply (never values from the wrong scope)", async () => {
    const { acks, pair } = await bootWithState(5, {
      children: [],
      state: { count: 1 },
      tagName: "div",
    });
    acks.length = 0;

    pair.parent.post({
      contextPath: null,
      exprs: [{ id: "x", node: { operator: "+", target: 1, value: 1 } }],
      gen: 3, // The render this targeted was superseded.
      kind: "evalExpr",
      reqId: 9,
    });
    pair.flush();
    pair.flush();

    const [reply] = evalResults(acks);
    expect(reply).toMatchObject({ gen: 3, reqId: 9, results: [] });
  });

  test("guards errors per expression and never mutates the live canvas state", async () => {
    const doc = {
      children: [{ children: ["Hi"], tagName: "h1" }],
      state: { cart: [1, 2] },
      tagName: "div",
    };
    const { acks, pair } = await bootWithState(1, doc);
    acks.length = 0;

    const push = { operator: "push", target: { $ref: "#/state/cart" }, value: 3 };
    pair.parent.post({
      contextPath: null,
      exprs: [
        { id: "bad", node: { operator: "bogus", target: 1 } },
        { id: "mutate", node: push },
      ],
      gen: 1,
      kind: "evalExpr",
      reqId: 1,
    });
    pair.flush();
    pair.flush();
    // Evaluate the mutating expression AGAIN: were the live scope touched, cart would have grown
    // And push would now report 4.
    pair.parent.post({
      contextPath: null,
      exprs: [{ id: "mutate", node: push }],
      gen: 1,
      kind: "evalExpr",
      reqId: 2,
    });
    pair.flush();
    pair.flush();

    const replies = evalResults(acks);
    expect(replies[0]!.results[0]!.error).toContain("unknown operator");
    expect(new Map(replies[0]!.results[1]!.values).get("")).toBe("3");
    expect(new Map(replies[1]!.results[0]!.values).get("")).toBe("3"); // Same pre-mutation state.
  });

  test("binds the first rendered item's $map context for a repeater-template contextPath", async () => {
    const doc = {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/products" },
          map: { children: [{ tagName: "h3" }], tagName: "li" },
        },
      ],
      state: { products: [{ title: "Kubota U35" }, { title: "Other" }] },
      tagName: "ul",
    };
    const { acks, pair } = await bootWithState(1, doc);
    acks.length = 0;

    pair.parent.post({
      contextPath: ["children", 0, "map", "children", 0],
      exprs: [
        { id: "t", node: { operator: "??", target: { $ref: "$map/item/title" }, value: "?" } },
      ],
      gen: 1,
      kind: "evalExpr",
      reqId: 3,
    });
    pair.flush();
    pair.flush();

    const [reply] = evalResults(acks);
    expect(reply!.results[0]!.error).toBeUndefined();
    expect(new Map(reply!.results[0]!.values).get("")).toBe('"Kubota U35"');
  });
});

describe("startCanvasIframe — content-height auto-sizing + wheel forwarding", () => {
  const freshH1 = () => ({ children: [{ children: ["Hi"], tagName: "h1" }], tagName: "div" });

  // Append the container so its ownerDocument is the live document the wheel listener binds to and the
  // Stubbed scrollHeight is read from.
  async function bootRendered(gen: number) {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(gen, freshH1(), freshH1()));
    pair.flush();
    await flush();
    pair.flush();
    return { acks, container, pair };
  }

  test("posts the measured content height after a successful render", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    // Stub the layout-free happy-dom scrollHeight so the post-render measure has a concrete value.
    Object.defineProperty(container, "scrollHeight", { configurable: true, value: 1234 });

    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(1, freshH1(), freshH1()));
    pair.flush(); // Deliver the render command.
    await flush(); // Let the async render settle (postContentHeight runs right after renderComplete).
    pair.flush(); // Deliver the acks back to the parent.

    // A plain page root → fragment:false (the host keeps its 480px floor).
    expect(acks).toContainEqual({ fragment: false, height: 1234, kind: "contentHeight" });
  });

  test("flags fragment:true when the rendered root is a component definition (data-jx-definition-root)", async () => {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    Object.defineProperty(container, "scrollHeight", { configurable: true, value: 400 });

    teardown = startCanvasIframe({ channel: pair.iframe, container });
    // A doc whose root tag is a custom element → makeStamper marks it data-jx-definition-root.
    const compDoc = { children: [{ children: ["Hi"], tagName: "h2" }], tagName: "x-cta-frag" };
    pair.parent.post(renderMsg(1, compDoc, compDoc));
    pair.flush();
    await flush();
    pair.flush();

    const root = container.firstElementChild;
    if (!(root instanceof HTMLElement)) {
      throw new TypeError("expected the render to mount an element root");
    }
    expect(root.dataset.jxDefinitionRoot).toBe("");
    expect(acks).toContainEqual({ fragment: true, height: 400, kind: "contentHeight" });
  });

  test("forwards a wheel event (deltas) to the parent and prevents the default", async () => {
    const { acks, container, pair } = await bootRendered(1);
    acks.length = 0;

    const evt = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 200,
      ctrlKey: true,
      deltaX: 3,
      deltaY: 7,
      metaKey: false,
      shiftKey: true,
    });
    container.ownerDocument.dispatchEvent(evt);
    pair.flush(); // Deliver the forwardWheel post back to the parent.

    // Happy-dom's WheelEvent extends UIEvent (not MouseEvent), so clientX/Y + modifiers are undefined;
    // The deterministically-assertable forwarded fields are the deltas. preventDefault is honored.
    const wheel = acks.find((m) => m.kind === "forwardWheel");
    expect(wheel).toMatchObject({ deltaX: 3, deltaY: 7, kind: "forwardWheel" });
    expect(evt.defaultPrevented).toBe(true);
  });

  test("Space with no caret session reports panKey, and a rebinding on Space is forwarded instead", async () => {
    const { acks, container, pair } = await bootRendered(1);
    acks.length = 0;
    const doc = container.ownerDocument;
    const space = () => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: " " });
    const held = space();
    doc.body.dispatchEvent(held);
    doc.body.dispatchEvent(
      new KeyboardEvent("keyup", { bubbles: true, cancelable: true, key: " " }),
    );
    pair.flush();
    expect(held.defaultPrevented).toBe(true);
    expect(acks.filter((m) => m.kind === "panKey")).toEqual([
      { held: true, kind: "panKey" },
      { held: false, kind: "panKey" },
    ]);

    acks.length = 0;
    pair.parent.post({ chords: [{ chord: " ", scope: "global" }], kind: "keymap", mac: false });
    pair.flush();
    doc.body.dispatchEvent(space());
    pair.flush();
    expect(acks.map((m) => m.kind)).toEqual(["forwardKey"]);
  });

  describe("a middle-button drag", () => {
    function middle(type: string, init: PointerEventInit & { screenX?: number; screenY?: number }) {
      const e = new PointerEvent(type, { bubbles: true, button: 1, cancelable: true, ...init });
      for (const k of ["screenX", "screenY"] as const) {
        if (init[k] !== undefined) {
          Object.defineProperty(e, k, { value: init[k] });
        }
      }
      return e;
    }

    test("in Design relays forwardPan in screen space, and Edit relays nothing", async () => {
      const { acks, container, pair } = await bootRendered(1);
      const doc = container.ownerDocument;
      const root = doc.documentElement;
      root.setPointerCapture = () => {};
      acks.length = 0;

      const down = middle("pointerdown", { pointerId: 1, screenX: 10, screenY: 10 });
      doc.body.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(root.style.cursor).toBe("grabbing");
      root.dispatchEvent(middle("pointermove", { pointerId: 1, screenX: 14, screenY: 25 }));
      root.dispatchEvent(middle("pointerup", { pointerId: 1 }));
      const aux = new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true });
      doc.body.dispatchEvent(aux);
      pair.flush();
      expect(root.style.cursor).toBe("");
      expect(aux.defaultPrevented).toBe(true);
      expect(acks.map((m) => m.kind)).toEqual([
        "paneFocus",
        "forwardPan",
        "forwardPan",
        "forwardPan",
      ]);
      expect(acks.filter((m) => m.kind === "forwardPan")).toEqual([
        { dx: 0, dy: 0, kind: "forwardPan", phase: "start" },
        { dx: 4, dy: 15, kind: "forwardPan", phase: "move" },
        { dx: 0, dy: 0, kind: "forwardPan", phase: "end" },
      ]);

      // A cancelled drag ends the relay too.
      acks.length = 0;
      doc.body.dispatchEvent(middle("pointerdown", { pointerId: 2, screenX: 0, screenY: 0 }));
      root.dispatchEvent(middle("pointercancel", { pointerId: 2 }));
      pair.flush();
      expect(acks.at(-1)).toEqual({ dx: 0, dy: 0, kind: "forwardPan", phase: "end" });

      // Edit owns its own scroll: nothing is relayed, nothing prevented.
      pair.parent.post(renderMsg(2, freshH1(), freshH1(), { mode: "edit" }));
      pair.flush();
      await flush();
      pair.flush();
      acks.length = 0;
      const editDown = middle("pointerdown", { pointerId: 3, screenX: 1, screenY: 1 });
      doc.body.dispatchEvent(editDown);
      const editAux = new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true });
      doc.body.dispatchEvent(editAux);
      pair.flush();
      expect(acks.some((m) => m.kind === "forwardPan")).toBe(false);
      expect(editAux.defaultPrevented).toBe(false);
    });

    test("a primary press is not a pan, and teardown removes the relay", async () => {
      const { acks, container, pair } = await bootRendered(1);
      const doc = container.ownerDocument;
      acks.length = 0;
      doc.body.dispatchEvent(middle("pointerdown", { button: 0, pointerId: 4 }));
      pair.flush();
      expect(acks.some((m) => m.kind === "forwardPan")).toBe(false);
      teardown!();
      teardown = undefined;
      doc.body.dispatchEvent(middle("pointerdown", { pointerId: 5 }));
      pair.flush();
      expect(acks.some((m) => m.kind === "forwardPan")).toBe(false);
    });
  });

  test("teardown removes the wheel listener: a later wheel dispatch posts nothing", async () => {
    const { acks, container, pair } = await bootRendered(1);
    teardown!();
    teardown = undefined;
    acks.length = 0;

    container.ownerDocument.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 9, deltaY: 9 }),
    );
    pair.flush();

    expect(acks.some((m) => m.kind === "forwardWheel")).toBe(false);
  });
});

// ─── Render/patch vs live edit session (tab-identity lifecycle guards) ─────────

describe("render/patch vs live edit session", () => {
  /* A second node, so a patch "on another node" has one to land on: with one child it failed. */
  const P_DOC = () => ({
    children: [
      { children: ["Hi"], tagName: "p" },
      { tagName: "h2", textContent: "Other" },
    ],
    tagName: "div",
  });

  async function bootEditable() {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(1, P_DOC(), P_DOC()));
    pair.flush();
    await flush();
    pair.flush();
    const { startEditing } = await import("../src/editor/inline-edit");
    const el = rendered(container, "p");
    const calls: string[] = [];
    startEditing(el, ["children", 0], {
      onCommit: (path, children, textContent) => {
        calls.push("commit");
        pair.iframe.post({ children, kind: "editCommit", path, textContent });
      },
      onEnd: () => {
        calls.push("end");
        pair.iframe.post({ kind: "editEnd" });
      },
      onInsert: () => {},
      onSplit: () => {},
    });
    return { acks, calls, container, el, pair };
  }

  test("a render arriving mid-session COMMITS it, and the commit precedes renderComplete", async () => {
    const { acks, container, el, pair } = await bootEditable();
    el.textContent = "typed";
    acks.length = 0;

    pair.parent.post(renderMsg(2, P_DOC(), P_DOC()));
    pair.flush();
    await flush();
    pair.flush();

    const { isEditing } = await import("../src/editor/inline-edit");
    expect(isEditing()).toBe(false);
    const kinds = acks.map((m) => m.kind);
    const commitIdx = kinds.indexOf("editCommit");
    const doneIdx = kinds.indexOf("renderComplete");
    // FIFO: the commit posts BEFORE the ack that flips the host's tab identity.
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(doneIdx).toBeGreaterThan(commitIdx);
    expect(acks[commitIdx]).toMatchObject({ path: ["children", 0], textContent: "typed" });
    expect(container.querySelector("p")).toBeTruthy();
  });

  test("a STALE-gen render does not end the session", async () => {
    const { acks, pair } = await bootEditable();
    acks.length = 0;

    pair.parent.post(renderMsg(0, P_DOC(), P_DOC()));
    pair.flush();
    await flush();
    pair.flush();

    const { isEditing, stopEditing } = await import("../src/editor/inline-edit");
    expect(isEditing()).toBe(true);
    expect(acks.some((m) => m.kind === "editCommit")).toBe(false);
    stopEditing();
  });

  test("a patch that re-renders the edited subtree ends the session first; text/style elsewhere do not", async () => {
    const { acks, pair } = await bootEditable();
    acks.length = 0;

    // In-place text patch on ANOTHER node — the session survives.
    pair.parent.post({
      forwardOps: [{ key: "textContent", op: "set-key", path: ["children", 1], value: "x" }],
      gen: 1,
      kind: "patch",
    });
    pair.flush();
    pair.flush();
    expect(acks.map((m) => m.kind)).toEqual(["patchComplete"]);
    const { isEditing } = await import("../src/editor/inline-edit");
    expect(isEditing()).toBe(true);

    // A children re-render on the edited node itself, which holds typing the document has not
    // Seen — commit-and-end BEFORE the patch applies.
    const { getActiveElement } = await import("../src/editor/inline-edit");
    getActiveElement()?.append(" typed");
    pair.parent.post({
      forwardOps: [{ key: "children", op: "set-key", path: ["children", 0], value: ["swapped"] }],
      gen: 1,
      kind: "patch",
    });
    pair.flush();
    expect(isEditing()).toBe(false);
    pair.flush(); // Deliver the commit the guard posted during the patch handling.
    expect(acks.some((m) => m.kind === "editCommit")).toBe(true);
  });

  test("a block the document already holds is released without a commit when it is redrawn", async () => {
    const { acks, pair } = await bootEditable();
    acks.length = 0;
    pair.parent.post({
      forwardOps: [{ key: "children", op: "set-key", path: ["children", 0], value: ["swapped"] }],
      gen: 1,
      kind: "patch",
    });
    pair.flush();
    const { isEditing } = await import("../src/editor/inline-edit");
    expect(isEditing()).toBe(false);
    pair.flush();
    // Nothing was typed, so there is nothing to write; the session simply ended.
    expect(acks.some((m) => m.kind === "editCommit")).toBe(false);
    expect(acks.some((m) => m.kind === "editEnd")).toBe(true);
  });
});

describe("patchDisturbsActiveEdit", () => {
  test("classifies ops against the live edit path", async () => {
    const { patchDisturbsActiveEdit } = await import("../src/canvas/iframe-entry");
    const { startEditing, stopEditing } = await import("../src/editor/inline-edit");

    // No session → nothing disturbs.
    expect(
      patchDisturbsActiveEdit([{ key: "children", op: "set-key", path: ["children", 0] }]),
    ).toBe(false);

    const el = document.createElement("p");
    document.body.append(el);
    startEditing(el, ["children", 0, "children", 1], {
      onCommit: () => {},
      onEnd: () => {},
      onInsert: () => {},
      onSplit: () => {},
    });
    try {
      // In-place set-keys (style/text/event) never disturb, wherever they land.
      expect(
        patchDisturbsActiveEdit([
          { key: "style", op: "set-key", path: ["children", 0, "children", 1] },
          { key: "textContent", op: "set-key", path: ["children", 0, "children", 1] },
          { key: "onclick", op: "set-key", path: ["children", 0, "children", 1] },
        ]),
      ).toBe(false);
      // A subtree-re-rendering set-key on an ancestor-or-self disturbs…
      expect(
        patchDisturbsActiveEdit([{ key: "children", op: "set-key", path: ["children", 0] }]),
      ).toBe(true);
      // …but on an unrelated branch does not.
      expect(
        patchDisturbsActiveEdit([{ key: "children", op: "set-key", path: ["children", 2] }]),
      ).toBe(false);
      // Structural ops compare their PARENT path (sibling churn can reflow the edited element).
      expect(
        patchDisturbsActiveEdit([
          { index: 0, node: {}, op: "insert-child", parentPath: ["children", 0] },
        ]),
      ).toBe(true);
      expect(
        patchDisturbsActiveEdit([{ index: 0, op: "remove-child", parentPath: ["children", 2] }]),
      ).toBe(false);
      // Move: either endpoint's parent counts.
      expect(
        patchDisturbsActiveEdit([
          {
            fromIndex: 0,
            fromParentPath: ["children", 2],
            op: "move-child",
            toIndex: 0,
            toParentPath: ["children", 0],
          },
        ]),
      ).toBe(true);
      expect(
        patchDisturbsActiveEdit([
          {
            fromIndex: 0,
            fromParentPath: ["children", 2],
            op: "move-child",
            toIndex: 1,
            toParentPath: ["children", 3],
          },
        ]),
      ).toBe(false);
    } finally {
      stopEditing();
    }
  });
});

// ─── Stylebook mode: live styleUpdate + interaction gates ───────────────────────

describe("startCanvasIframe — stylebook mode", () => {
  function stylebookMsg(gen: number, doc: JxMutableNode): ParentToIframe {
    return {
      colorScheme: null,
      doc,
      docBase: "http://localhost:3000/",
      gen,
      kind: "render",
      mapperCtx: { ...WIRE_CTX, canvasMode: "stylebook" },
      mode: "stylebook",
      shadowDoc: doc,
      siteStyle: null,
    };
  }

  const sbDoc = (color: string) => ({
    attributes: { class: "sb-root" },
    children: [{ children: ["Hi"], tagName: "p" }],
    style: { "& .element-card-preview p": { color } },
    tagName: "div",
  });

  async function bootStylebook(gen: number) {
    // Adopted rules live on the document and outlive the per-test body reset.
    resetDocumentStyles();
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(stylebookMsg(gen, sbDoc("red")));
    pair.flush();
    await flush();
    pair.flush();
    return { acks, container, pair };
  }

  const headCss = () => documentStyleText();

  test("styleUpdate at the rendered gen reapplies the root style WITHOUT a re-render", async () => {
    const { container, pair } = await bootStylebook(3);
    expect(headCss()).toContain("color: red");
    const rootBefore = container.firstElementChild;

    pair.parent.post({
      gen: 3,
      kind: "styleUpdate",
      style: { "& .element-card-preview p": { color: "blue" } },
    });
    pair.flush();

    const css = headCss();
    expect(css).toContain("color: blue");
    expect(css).not.toContain("color: red");
    // Same DOM root — the whole point: no iframe re-render, no CLS.
    expect(container.firstElementChild).toBe(rootBefore);
  });

  test("a stale-gen styleUpdate is dropped", async () => {
    const { pair } = await bootStylebook(4);
    pair.parent.post({
      gen: 3,
      kind: "styleUpdate",
      style: { "& .element-card-preview p": { color: "blue" } },
    });
    pair.flush();
    const css = headCss();
    expect(css).toContain("color: red");
    expect(css).not.toContain("color: blue");
  });

  test("dblclick does NOT start an inline-edit session on a specimen", async () => {
    const { container, pair } = await bootStylebook(5);
    const p = rendered(container, "p");
    p.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    pair.flush();
    await flush();
    const { isEditing } = await import("../src/editor/inline-edit");
    expect(isEditing()).toBe(false);
    expect(p.getAttribute("contenteditable")).toBeNull();
  });

  test("pointer movement posts hover hits but never insertZones; pointerdown never arms a grab", async () => {
    const { acks, container, pair } = await bootStylebook(6);
    const p = rendered(container, "p");
    acks.length = 0;

    p.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    // Hover + insert zones are coalesced into one rAF, so the move's effects land next frame.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    pair.flush();
    expect(acks.some((m) => m.kind === "hover")).toBe(true);
    expect(acks.some((m) => m.kind === "insertZones")).toBe(false);

    // A press-and-drag on a specimen selects text at most; it never originates a reorder — canvas
    // Drags come only from the block action bar's handle.
    p.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
    );
    container.ownerDocument.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientX: 60, clientY: 10 }),
    );
    pair.flush();
    expect(acks.some((m) => m.kind === "dragOver")).toBe(false);
  });

  test("clicks still post hits (the parent decodes them to stylebook tags)", async () => {
    const { acks, container, pair } = await bootStylebook(7);
    const p = rendered(container, "p");
    acks.length = 0;
    p.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    pair.flush();
    const hit = findAck(acks, "hit");
    expect(hit?.hit.path).toEqual(["children", 0]);
  });
});

// ─── Layout chrome: the first click a new author makes ─────────────────────────

describe("layoutHitFor", () => {
  test("resolves the nearest layout region and reads its origin off the DOM", () => {
    const header = document.createElement("header");
    header.className = "site-header";
    header.dataset.jxLayoutRegion = "";
    header.dataset.jxLayoutFile = "layouts/base.json";
    header.dataset.jxLayoutPath = '["children",0]';
    const h1 = document.createElement("h1");
    h1.dataset.jxLayoutRegion = "";
    h1.dataset.jxLayoutFile = "layouts/base.json";
    h1.dataset.jxLayoutPath = '["children",0,"children",0]';
    header.append(h1);
    document.body.append(header);

    // The INNERMOST region answers: "My Site" is the thing the author pointed at, and it is the
    // Node the layout should open at — not the whole header.
    expect(layoutHitFor(h1)).toMatchObject({
      className: "",
      layoutFile: "layouts/base.json",
      layoutPath: ["children", 0, "children", 0],
      tagName: "h1",
    });
    expect(layoutHitFor(header)).toMatchObject({ className: "site-header", tagName: "header" });
    header.remove();
  });

  test("page content always wins: a node with a document path is never a layout hit", () => {
    const main = document.createElement("main");
    main.dataset.jxLayoutRegion = "";
    main.dataset.jxLayoutPath = "[]";
    const p = document.createElement("p");
    p.dataset.jxPath = '["children",0]';
    main.append(p);
    document.body.append(main);
    expect(layoutHitFor(p)).toBeNull();
    main.remove();
  });

  test("returns null for empty canvas and for non-element targets", () => {
    const div = document.createElement("div");
    document.body.append(div);
    expect(layoutHitFor(div)).toBeNull();
    expect(layoutHitFor(null)).toBeNull();
    expect(layoutHitFor(document.createTextNode("x"))).toBeNull();
    div.remove();
  });

  test("a region with no stamped origin degrades to an empty file and root path", () => {
    const el = document.createElement("footer");
    el.dataset.jxLayoutRegion = "";
    document.body.append(el);
    expect(layoutHitFor(el)).toMatchObject({ layoutFile: "", layoutPath: [] });
    el.remove();
  });
});

describe("startCanvasIframe — layout chrome clicks", () => {
  /** A layout with a header + footer around a <main> that holds the page's <p>. */
  const LAYOUT_FILE = "layouts/base.json";
  const mark = (path: (string | number)[]) => ({ file: LAYOUT_FILE, path });
  const wrappedDoc = () => ({
    $__layout: mark([]),
    children: [
      {
        $__layout: mark(["children", 0]),
        children: [
          { $__layout: mark(["children", 0, "children", 0]), children: ["My Site"], tagName: "h1" },
        ],
        tagName: "header",
      },
      {
        $__layout: mark(["children", 1]),
        children: [{ children: ["Hello"], tagName: "p" }],
        tagName: "main",
      },
    ],
    tagName: "div",
  });

  const LAYOUT_CTX: WireMapperCtx = {
    canvasMode: "design",
    layoutWrapped: true,
    pageContentOffset: 0,
    pageContentPrefix: ["children", 1, "children"],
  };

  async function bootWrapped(mode: CanvasMode = "design") {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post({
      ...renderMsg(1, wrappedDoc(), wrappedDoc()),
      mapperCtx: { ...LAYOUT_CTX, canvasMode: mode },
      mode,
    });
    pair.flush();
    await flush();
    pair.flush();
    acks.length = 0;
    return { acks, container, pair };
  }

  test('clicking "My Site" in the layout header posts a layoutHit naming the file and node', async () => {
    const { acks, container, pair } = await bootWrapped();
    const h1 = rendered(container, "h1");
    // The bug this closes: no data-jx-path here, so the ordinary hit path reports nothing at all.
    expect(h1.dataset.jxPath).toBeUndefined();

    h1.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    pair.flush();

    expect(acks.some((m) => m.kind === "hit")).toBe(false);
    const layout = findAck(acks, "layoutHit");
    expect(layout?.hit).toMatchObject({
      layoutFile: LAYOUT_FILE,
      layoutPath: ["children", 0, "children", 0],
      tagName: "h1",
    });
  });

  test("no caret can land in layout chrome: the header subtree is contenteditable=false", async () => {
    const { container } = await bootWrapped();
    expect(container.querySelector("header")!.getAttribute("contenteditable")).toBe("false");
    expect(container.querySelector("h1")!.getAttribute("contenteditable")).toBe("false");
    // …but the <main> that wraps the page content stays a live part of the editing host.
    expect(container.querySelector("main")!.getAttribute("contenteditable")).toBeNull();
    expect(container.querySelector("main")!.dataset.jxLayoutRegion).toBeUndefined();
  });

  test("clicking real page content still selects it, and posts no layoutHit", async () => {
    const { acks, container, pair } = await bootWrapped();
    const p = rendered(container, "p");
    expect(p.dataset.jxPath).toBe('["children",0]');

    p.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    pair.flush();

    expect(acks.some((m) => m.kind === "layoutHit")).toBe(false);
    const hit = findAck(acks, "hit");
    expect(hit?.hit.path).toEqual(["children", 0]);
  });

  test("a frame that is not editing (a diff, the stylebook) reports no layout chrome click", async () => {
    for (const mode of ["git-diff", "stylebook"] as const) {
      const { acks, container, pair } = await bootWrapped(mode);
      container.querySelector("h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      pair.flush();
      expect(acks.some((m) => m.kind === "layoutHit")).toBe(false);
      teardown!();
      teardown = undefined;
      container.remove();
    }
  });

  test("teardown removes the layout click listener", async () => {
    const { acks, container, pair } = await bootWrapped();
    teardown!();
    teardown = undefined;
    acks.length = 0;
    container.querySelector("h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    pair.flush();
    expect(acks.some((m) => m.kind === "layoutHit")).toBe(false);
  });
});

describe("startCanvasIframe — setPopoverOpen", () => {
  /** Mount a frame showing POPOVER_DOC in `mode` and return the channel pair. */
  async function mounted(mode: CanvasMode = "design") {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(1, POPOVER_DOC, POPOVER_DOC, { mode }));
    pair.flush();
    await flush();
    pair.flush();
    return pair;
  }

  test("the render de-popovers the panel, so it leaves the top layer", async () => {
    await mounted();
    expect(panel()).not.toBeNull();
    expect(panel()!.getAttribute("popover")).toBeNull();
  });

  test("opening flips one attribute and needs no re-render", async () => {
    const pair = await mounted();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    pair.parent.post({ kind: "setPopoverOpen", path: ["children", 0] });
    pair.flush();
    expect(panel()!.dataset.jxPopoverOpen).toBe("");
    expect(acks.some((m) => m.kind === "renderComplete")).toBe(false);
  });

  test("null closes it again", async () => {
    const pair = await mounted();
    pair.parent.post({ kind: "setPopoverOpen", path: ["children", 0] });
    pair.flush();
    pair.parent.post({ kind: "setPopoverOpen", path: null });
    pair.flush();
    expect(panel()!.dataset.jxPopoverOpen).toBeUndefined();
  });

  test("a render restores the open panel, because a render replaces the DOM", async () => {
    const pair = await mounted();
    pair.parent.post(renderMsg(2, POPOVER_DOC, POPOVER_DOC, { popoverOpen: ["children", 0] }));
    pair.flush();
    await flush();
    pair.flush();
    expect(panel()!.dataset.jxPopoverOpen).toBe("");
  });
});

describe("startCanvasIframe — setDialogOpen", () => {
  /** Mount a frame showing DIALOG_DOC in `mode` and return the channel pair. */
  async function mounted(mode: CanvasMode = "design") {
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(1, DIALOG_DOC, DIALOG_DOC, { mode }));
    pair.flush();
    await flush();
    pair.flush();
    return pair;
  }

  test("the render de-links the dialog, so it never reaches the top layer", async () => {
    // A `<dialog open>` in the canvas would be a real modal over the editor: it would take focus,
    // Make the rest of the page inert, and the reader could not select the node they are editing.
    await mounted();
    expect(dialogEl()).not.toBeNull();
    expect(dialogEl()!.hasAttribute("open")).toBe(false);
    expect(dialogEl()!.dataset["jxOpen"]).toBe("");
  });

  test("opening flips one attribute and needs no re-render", async () => {
    const pair = await mounted();
    const acks: IframeToParent[] = [];
    pair.parent.onMessage((m) => acks.push(m));
    pair.parent.post({ kind: "setDialogOpen", path: ["children", 0] });
    pair.flush();
    expect(dialogEl()!.dataset["jxDialogOpen"]).toBe("");
    expect(acks.some((m) => m.kind === "renderComplete")).toBe(false);
  });

  test("null closes it again", async () => {
    const pair = await mounted();
    pair.parent.post({ kind: "setDialogOpen", path: ["children", 0] });
    pair.flush();
    pair.parent.post({ kind: "setDialogOpen", path: null });
    pair.flush();
    expect(dialogEl()!.dataset["jxDialogOpen"]).toBeUndefined();
  });

  test("a render restores the open dialog, because a render replaces the DOM", async () => {
    const pair = await mounted();
    pair.parent.post(renderMsg(2, DIALOG_DOC, DIALOG_DOC, { dialogOpen: ["children", 0] }));
    pair.flush();
    await flush();
    pair.flush();
    expect(dialogEl()!.dataset["jxDialogOpen"]).toBe("");
  });

  test("the two reveal rules compose: a popover opens inside an open dialog", async () => {
    // Each rule clears only its own marker, so a menu opening inside a dialog must not close the
    // Dialog under the author's hands — and the dialog's own path must not close the menu either.
    const pair = fakeChannelPair<ParentToIframe, IframeToParent>();
    const container = document.createElement("div");
    document.body.append(container);
    teardown = startCanvasIframe({ channel: pair.iframe, container });
    pair.parent.post(renderMsg(1, BOTH_DOC, BOTH_DOC));
    pair.flush();
    await flush();
    pair.flush();

    pair.parent.post({ kind: "setDialogOpen", path: ["children", 0] });
    pair.flush();
    pair.parent.post({ kind: "setPopoverOpen", path: ["children", 0, "children", 0] });
    pair.flush();
    expect(dialogEl()!.dataset["jxDialogOpen"]).toBe("");
    expect(panel()!.dataset["jxPopoverOpen"]).toBe("");

    // Closing the dialog leaves the menu's own marker alone; the host owns that decision.
    pair.parent.post({ kind: "setDialogOpen", path: null });
    pair.flush();
    expect(dialogEl()!.dataset["jxDialogOpen"]).toBeUndefined();
    expect(panel()!.dataset["jxPopoverOpen"]).toBe("");
  });
});
