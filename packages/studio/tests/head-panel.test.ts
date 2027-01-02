/**
 * The Navigator's Page panel — `src/panels/head-panel.ts`, the flow, and
 * `src/surfaces/panel-page.json`, the document it mounts — plus the merged-`$head` preview model
 * that has no surface at all.
 *
 * **Everything visual is addressed by `part`, `role` or `data-prop`**, because the panel is a
 * document: there is no `sp-textfield`, `sp-picker`, `.imports-section` or `.set-dot` left to find,
 * and a document may emit no class at all. A section carries the `data-section` it is about and a
 * row the `data-prop` a reader and `ui/regions.ts`'s `field:<prop>` grammar call it, so a query
 * says which thing it is acting on rather than counting siblings.
 *
 * **Every paint is awaited.** `mountSurface` is asynchronous and each kit element settles its own
 * template one `connectedCallback` after that, so the `render(); assert;` these tests used to do
 * would now assert against an empty container. The host is also ATTACHED, because a kit element
 * renders on connect and a detached one gets `<jx-textfield>` tags with nothing inside them.
 *
 * **An edit is made on the NATIVE control inside the kit element** (`[part="input"]` for a field,
 * `[part="control"]` for a select or a checkbox), because that is what a reader's edit is: the
 * element hears its own control's event and lets it bubble on. Writing the host's `value` property
 * would move the element without ever telling the control.
 *
 * **The media picker is DOUBLED.** Its two behaviours reach the panel through a lazy `import()`, so
 * without a double there is nothing to assert against — and two real dynamic imports of one module
 * can race Bun's coverage recorder into dropping the file.
 */
import {
  flush,
  installMockPlatform,
  pointer,
  resetStudioState,
  resetWorkspaceWithTab,
} from "./harness";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { REFUSAL, publishRefusing } from "./refusing-registry";
import { problems, resetNotifications } from "../src/services/notify";
import { setProjectState } from "../src/store";
import { closeAllTabs } from "../src/workspace/workspace";
import { createCommandRegistry } from "../src/commands/registry";
import { emptyContext } from "../src/commands/context";
import { activeRegistry, setActiveRegistry } from "../src/commands/active-registry";

import type { HeadLayers, SeoPreview } from "../src/panels/head-panel";
import type { FormatFrontmatter } from "../src/format/format-host";
import type { DirEntry } from "../src/types";
import type {
  JsonObject,
  JxHeadEntry,
  JxMutableNode,
  MetaKeyAttribute,
} from "@jxsuite/schema/types";

/** Every browse and upload the panel asked the media picker for, in order. */
const mediaCalls: string[] = [];
let browseAnchor: HTMLElement | null = null;
let browseCommit: ((val: string) => void) | null = null;
/** The options of the last Browse: whether it listed pictures only. */
let browseOptions: { images?: boolean } | undefined;
let uploadCommit: ((val: string) => void) | null = null;
void mock.module("../src/ui/media-picker.js", () => ({
  invalidateMediaCache: () => {},
  pickAndUpload: (onCommit: (val: string) => void) => {
    mediaCalls.push("upload");
    uploadCommit = onCommit;
  },
  showMediaPickerPopover: (
    anchor: HTMLElement,
    onCommit: (val: string) => void,
    pickOptions?: { images?: boolean },
  ) => {
    mediaCalls.push("browse");
    browseAnchor = anchor;
    browseCommit = onCommit;
    browseOptions = pickOptions;
  },
  uploadAndAssign: () => Promise.resolve(null),
  // Reached through the form controls the panel's graph now loads; never driven here.
  isMediaScanPath: () => false,
  mountMediaPicker: () => {},
  onProjectMediaChange: () => () => {},
  openFullMediaPicker: () => Promise.resolve(null),
  projectMediaFiles: () => null,
  unmountMediaPicker: () => {},
}));

/* The Layout row's Edit template reaches the file opener through a lazy `import()` too, so it is
   doubled for the same reason: a witness to assert against, and no real import to overlap. */
const openedFiles: string[] = [];
void mock.module("../src/files/files.js", () => ({
  openFileInTab: (path: string) => {
    openedFiles.push(path);
    return Promise.resolve();
  },
}));

const {
  BUILD_FALLBACK_TITLE,
  applyContentMutation,
  COMPONENT_TAB_MESSAGE,
  GRID_TAB_MESSAGE,
  buildSeoPreview,
  invalidateLayoutHeadCache,
  invalidateLayoutPickerCache,
  layoutDisplayName,
  layoutHeadEntries,
  bindPageHost,
  buildHeadDoc,
  fieldDragData,
  pageDescription,
  pageTabTitle,
  reservedFmKeys,
  setPageDescription,
  renderPagePanel,
  renderPageTab,
  resolveMetaField,
  resolveSeoUrl,
  resolveTitleField,
  seoField,
  seoPreviewFor,
  visibleLength,
} = await import("../src/panels/head-panel");
const { invalidateLayoutCache } = await import("../src/site-context");

// ─── Local helpers ────────────────────────────────────────────────────────────

/**
 * Collect scheduled timers instead of running them, and honour cancellation.
 *
 * The one way to drive the debounce, and the reason there is no "fire every callback on the spot"
 * variant beside it: that shape has to stub `clearTimeout` to a no-op, so a test written with it
 * cannot tell a cancelled debounce from one that ran — which is exactly the distinction the
 * pending-edit guard exists for — and the timer it failed to cancel stays on the REAL queue, to
 * fire `INPUT_DEBOUNCE` later into whichever document the panel holds by then. This one records,
 * cancels for real, and lets the test fire whatever survived.
 */
function withCapturedTimers<T>(fn: (runPending: () => void) => T): T {
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const pending = new Map<number, () => void>();
  let next = 1;
  const capture = (cb: () => void) => {
    next += 1;
    pending.set(next, cb);
    return next;
  };
  const cancel = (id: number) => {
    pending.delete(id);
  };
  /* SAFETY: every setTimeout caller inside fn passes a callback and only hands the handle back to
     clearTimeout, which is `cancel` for the same span and keys `pending` by exactly the numbers
     `capture` returned, so the numeric handle is never inspected as a Timer. */
  globalThis.setTimeout = capture as typeof setTimeout;
  /* SAFETY: while fn runs, the only handles in circulation are the numbers `capture` minted, so
     `cancel` is never handed a Timer object or a string. */
  globalThis.clearTimeout = cancel as typeof clearTimeout;
  try {
    return fn(() => {
      const due = [...pending.values()];
      pending.clear();
      for (const cb of due) {
        cb();
      }
    });
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
}

interface Drawn {
  host: HTMLElement;
  doc: JxMutableNode;
  mutations: number;
  leftPanelRenders: number;
}

/**
 * Draw the panel into a fresh, attached host and let the document mount.
 *
 * A fresh host is also a fresh draft — the panel drops a half-typed tag when its content area is
 * replaced — so each call starts with an empty add form without reaching into module state.
 */
async function draw(doc: JxMutableNode): Promise<Drawn> {
  const host = document.createElement("div");
  document.body.append(host);
  const result: Drawn = {
    doc,
    host,
    leftPanelRenders: 0,
    mutations: 0,
  };
  renderPagePanel(host, {
    applyMutation: (fn) => {
      result.mutations += 1;
      fn(result.doc);
    },
    document: result.doc,
    rerender: () => {
      result.leftPanelRenders += 1;
    },
  });
  await flush(4);
  return result;
}

/** One band of the panel, by the name it is addressed under. */
function section(host: HTMLElement, key: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[part="section"][data-section="${key}"]`);
}

/** A band's heading. */
function heading(host: HTMLElement, key: string): string {
  return section(host, key)?.querySelector('[part="title"]')?.textContent ?? "";
}

/** One row, by the name a reader and the inspector call it. */
function row(scope: ParentNode, prop: string): HTMLElement {
  const el = scope.querySelector(`[data-prop="${prop}"]`);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`row not found: ${prop}`);
  }
  return el;
}

/** The kit element a row draws. */
function widget(scope: ParentNode, prop: string): HTMLElement {
  const el = row(scope, prop).querySelector('[part="widget"]');
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`row ${prop} draws no widget`);
  }
  return el;
}

/** The native control inside a kit element — what a reader actually types into or picks from. */
function control(scope: ParentNode, prop: string): HTMLInputElement {
  const el = widget(scope, prop).querySelector<HTMLInputElement>(
    '[part="input"], [part="control"]',
  );
  if (!el) {
    throw new Error(`no native control inside the ${prop} widget`);
  }
  return el;
}

/** Type and commit, the way a reader does: the write and the event are both on the control. */
function setAndFire(scope: ParentNode, prop: string, value: string, type = "change"): void {
  const el = control(scope, prop);
  el.value = value;
  el.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Press a row's clear dot. */
function clearRow(scope: ParentNode, prop: string): void {
  const chip = row(scope, prop).querySelector<HTMLElement>('[part="chip"]');
  if (!chip) {
    throw new Error(`row ${prop} has no clear chip`);
  }
  if (chip.dataset.state !== "set") {
    throw new Error(`row ${prop}'s clear chip is not in the set state`);
  }
  pointer(chip, "click");
}

/** Whether a row draws its clear dot (studio-ui-guidelines.md §4.2): "set on this document". */
function hasChip(scope: ParentNode, prop: string): boolean {
  return row(scope, prop).querySelector('[part="chip"]') !== null;
}

/** The labels a picker offers, in the order they are offered. */
function options(scope: ParentNode, prop: string): string[] {
  return [...widget(scope, prop).querySelectorAll('option[part="option"] [part="text"]')].map((t) =>
    t.textContent.trim(),
  );
}

function metaContent(
  doc: JxMutableNode,
  attr: string,
  keyName: string,
): string | boolean | undefined {
  return (doc.$head ?? []).find((e) => e.tagName === "meta" && e.attributes?.[attr] === keyName)
    ?.attributes?.content;
}

beforeEach(() => {
  mediaCalls.length = 0;
  browseAnchor = null;
  browseCommit = null;
  browseOptions = undefined;
  uploadCommit = null;
  for (const stale of document.querySelectorAll("body > div:not([id])")) {
    stale.remove();
  }
  installMockPlatform();
  resetStudioState();
  closeAllTabs();
  invalidateLayoutPickerCache();
});

// ─── Page section ─────────────────────────────────────────────────────────────

describe("page section", () => {
  test("renders title with a set dot when present; the dot deletes doc.title", async () => {
    const drawn = await draw({ tagName: "div", title: "Hello" });
    const page = section(drawn.host, "page")!;
    expect(row(page, "title").querySelector('[part="row-name"]')?.textContent).toBe("Title");
    clearRow(page, "title");
    expect(drawn.doc.title).toBeUndefined();
  });

  test("committing a title sets doc.title; whitespace-only deletes it", async () => {
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "page")!;
    expect(hasChip(page, "title")).toBe(false);
    setAndFire(page, "title", "My Page");
    expect(drawn.doc.title).toBe("My Page");
    setAndFire(page, "title", "   ");
    expect(drawn.doc.title).toBeUndefined();
  });

  test("description meta upserts: add, replace in place, then remove", async () => {
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "search")!;
    setAndFire(page, "description", "First");
    expect(metaContent(drawn.doc, "name", "description")).toBe("First");
    expect(drawn.doc.$head).toHaveLength(1);
    setAndFire(page, "description", "Second");
    expect(metaContent(drawn.doc, "name", "description")).toBe("Second");
    expect(drawn.doc.$head).toHaveLength(1); // Replaced, not appended
    setAndFire(page, "description", "");
    expect(metaContent(drawn.doc, "name", "description")).toBeUndefined();
    expect(drawn.doc.$head).toHaveLength(0);
  });

  test("viewport field gets the canonical placeholder", async () => {
    const drawn = await draw({ tagName: "div" });
    expect(control(section(drawn.host, "advanced")!, "viewport").getAttribute("placeholder")).toBe(
      "width=device-width, initial-scale=1",
    );
  });

  test("icon row draws the media control; the dot removes the link entry", async () => {
    const head: JxHeadEntry[] = [
      { attributes: { href: "/favicon.ico", rel: "icon" }, tagName: "link" },
    ];
    const drawn = await draw({ $head: head, tagName: "div" });
    const page = section(drawn.host, "advanced")!;
    expect(row(page, "icon").querySelector('[part="media"]')).not.toBeNull();
    clearRow(page, "icon");
    expect(drawn.doc.$head).toHaveLength(0);
  });

  test("the icon field upserts the link entry (add, then replace in place)", async () => {
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "advanced")!;
    setAndFire(page, "icon", "/icon.svg");
    expect(drawn.doc.$head?.[0]?.attributes?.href).toBe("/icon.svg");
    setAndFire(page, "icon", "/icon2.svg");
    expect(drawn.doc.$head?.filter((e) => e.attributes?.rel === "icon")).toHaveLength(1);
    expect(drawn.doc.$head?.[0]?.attributes?.href).toBe("/icon2.svg");
  });

  test("typing into a field commits once, after the live-preview pause", async () => {
    /* Captured rather than immediate timers, because `withImmediateTimers` stubs `clearTimeout` to
       a no-op: the first keystroke's timer then survived the second, on the REAL queue, and fired
       `INPUT_DEBOUNCE` later into whatever document the panel held by then — which is a stray
       `description: half` in a test several hundred milliseconds down the file, appearing only when
       the suite ran slowly enough. Cancelling for real is also the stronger assertion: a survivor
       here would overwrite "whole" with "half" rather than escaping into another test. */
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "search")!;
    withCapturedTimers((runPending) => {
      // Un-flushed: the reader is still typing, so nothing has been written.
      setAndFire(page, "description", "half", "input");
      expect(metaContent(drawn.doc, "name", "description")).toBeUndefined();
      setAndFire(page, "description", "whole", "input");
      runPending();
    });
    expect(metaContent(drawn.doc, "name", "description")).toBe("whole");
  });

  test("a half-typed edit is dropped when the panel changes document, not landed on the next one", async () => {
    /* The debounce belongs to the DOCUMENT it was typed into. The panel keeps its host across a tab
       switch, so cancelling only on a new host let a queued commit outlive its subject and write,
       `INPUT_DEBOUNCE` later, into whatever was open by then. */
    const first = await draw({ tagName: "div" });
    const next: JxMutableNode = { tagName: "section" };

    withCapturedTimers((runPending) => {
      setAndFire(section(first.host, "search")!, "description", "half", "input");
      renderPagePanel(first.host, {
        applyMutation: (fn) => {
          fn(next);
        },
        document: next,
        rerender: () => {},
      });
      runPending();
    });

    expect(metaContent(next, "name", "description")).toBeUndefined();
    expect(metaContent(first.doc, "name", "description")).toBeUndefined();
  });
});

// ─── The media picker's two behaviours ───────────────────────────────────────

describe("media rows reach the shared picker rather than drawing one", () => {
  test("Browse opens the popover under the button and commits what it returns", async () => {
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "advanced")!;
    const browse = row(page, "icon").querySelector<HTMLElement>('[part="browse"]')!;
    pointer(browse, "click");
    await flush(2);
    expect(mediaCalls).toEqual(["browse"]);
    expect(browseAnchor).toBe(browse);
    // The icon holds a picture, so its browser lists pictures only.
    expect(browseOptions).toEqual({ images: true });
    browseCommit!("/from-browser.png");
    expect(drawn.doc.$head?.[0]?.attributes?.href).toBe("/from-browser.png");
  });

  /* A frontmatter media field lists pictures only when its schema says so (studio.md §9.3): the
     Document Header card drew these rows with that rule, and the Page tab, which carries them now,
     must not widen a video or document field into a picture-only list it could never be filled
     from. */
  test("a frontmatter media field browses pictures only when its schema says `format: image`", async () => {
    installMockPlatform();
    resetStudioState({
      projectConfig: {
        content: {
          posts: {
            format: "json",
            schema: {
              properties: {
                clip: { format: "uri-reference", type: "string" },
                hero: { format: "image", type: "string" },
              },
            },
            source: "./posts",
          },
        },
      },
    });
    closeAllTabs();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "posts/hello.json" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = {};
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;

    pointer(row(fm, "hero").querySelector<HTMLElement>('[part="browse"]')!, "click");
    await flush(2);
    expect(browseOptions).toEqual({ images: true });
    browseCommit!("/media/cover.png");
    expect(tab.doc.content.frontmatter.hero).toBe("/media/cover.png");

    pointer(row(fm, "clip").querySelector<HTMLElement>('[part="browse"]')!, "click");
    await flush(2);
    expect(browseOptions).toEqual({ images: false });
    browseCommit!("/media/talk.mp4");
    expect(tab.doc.content.frontmatter.clip).toBe("/media/talk.mp4");
  });

  test("Upload opens the OS picker and assigns what comes back", async () => {
    const drawn = await draw({ tagName: "div" });
    const og = section(drawn.host, "search")!;
    pointer(row(og, "og:image").querySelector<HTMLElement>('[part="upload"]')!, "click");
    await flush(2);
    expect(mediaCalls).toEqual(["upload"]);
    uploadCommit!("/uploaded.png");
    expect(metaContent(drawn.doc, "property", "og:image")).toBe("/uploaded.png");
  });

  test("an image value draws a thumbnail; a non-image draws none", async () => {
    const withImage = await draw({
      $head: [{ attributes: { content: "/card.png", property: "og:image" }, tagName: "meta" }],
      tagName: "div",
    });
    expect(
      row(section(withImage.host, "search")!, "og:image").querySelector('[part="thumb"]'),
    ).not.toBeNull();

    const withText = await draw({
      $head: [{ attributes: { content: "not-an-image", property: "og:image" }, tagName: "meta" }],
      tagName: "div",
    });
    expect(
      row(section(withText.host, "search")!, "og:image").querySelector('[part="thumb"]'),
    ).toBeNull();
  });
});

// ─── The social card ──────────────────────────────────────────────────────────

describe("the social card's fields", () => {
  test("og:description is a multiline field; og:image draws the media control", async () => {
    const drawn = await draw({ tagName: "div" });
    // "Multiline" is a fact about the control a reader types into, not about an attribute.
    expect(control(section(drawn.host, "advanced")!, "og:description").tagName.toLowerCase()).toBe(
      "textarea",
    );
    // The social card's picture is Search & sharing's: the one social field most pages set.
    const image = row(section(drawn.host, "search")!, "og:image");
    expect(image.querySelector('[part="row-name"]')?.textContent).toBe("Social image");
    expect(image.querySelector('[part="media"]')).not.toBeNull();
  });

  test("og:image commits a meta entry and its dot clears it", async () => {
    const head: JxHeadEntry[] = [
      { attributes: { content: "/old.png", property: "og:image" }, tagName: "meta" },
    ];
    const drawn = await draw({ $head: head, tagName: "div" });
    const og = section(drawn.host, "search")!;
    setAndFire(og, "og:image", "/new.png");
    expect(metaContent(drawn.doc, "property", "og:image")).toBe("/new.png");
    clearRow(og, "og:image");
    expect(metaContent(drawn.doc, "property", "og:image")).toBeUndefined();
  });

  test("og:title shows the existing value, commits trimmed updates, and its dot clears", async () => {
    const head: JxHeadEntry[] = [
      { attributes: { content: "Old", property: "og:title" }, tagName: "meta" },
    ];
    const drawn = await draw({ $head: head, tagName: "div" });
    const og = section(drawn.host, "advanced")!;
    expect(control(og, "og:title").value).toBe("Old");
    setAndFire(og, "og:title", "  New OG  ");
    expect(metaContent(drawn.doc, "property", "og:title")).toBe("New OG");
    clearRow(og, "og:title");
    expect(metaContent(drawn.doc, "property", "og:title")).toBeUndefined();
  });
});

// ─── The door to Search appearance ───────────────────────────────────────────

describe("the door to Search appearance", () => {
  test("the button runs the shared command rather than opening the modal itself", async () => {
    const ran: string[] = [];
    const registry = createCommandRegistry({ getContext: emptyContext });
    registry.register({
      category: "Document",
      id: "document.openSeo",
      level: "document",
      run: () => {
        ran.push("document.openSeo");
      },
      title: "Search Appearance",
      undo: "none",
    });
    setActiveRegistry(registry);
    try {
      const drawn = await draw({ tagName: "div" });
      const button = section(drawn.host, "search")!.querySelector<HTMLElement>(
        '[part="seo-button"]',
      )!;
      // The label part: the host's text now also carries the tip its hint renders (ui.md §5.1).
      expect(button.querySelector('[part="label"]')?.textContent.trim()).toBe("Search appearance…");
      pointer(button, "click");
      expect(ran).toEqual(["document.openSeo"]);
      // Ran THROUGH the registry, which is still the active one: the button opened nothing itself.
      expect(activeRegistry()).toBe(registry);
      // One door per surface and only one of them: no other band offers a second.
      expect(drawn.host.querySelectorAll('[part="seo-button"]')).toHaveLength(1);
    } finally {
      setActiveRegistry(null);
    }
  });
});

describe("a refused door", () => {
  test("a refused door is filed under Page", async () => {
    resetNotifications();
    publishRefusing("document.openSeo");
    try {
      const drawn = await draw({ tagName: "div" });
      const button = section(drawn.host, "search")!.querySelector<HTMLElement>(
        '[part="seo-button"]',
      )!;
      expect(() => pointer(button, "click")).not.toThrow();
      expect(problems.map((r) => [r.source, r.message])).toEqual([["Page", REFUSAL]]);
    } finally {
      setActiveRegistry(null);
      resetNotifications();
    }
  });
});

// ─── Custom entries ───────────────────────────────────────────────────────────

describe("custom $head entries", () => {
  const managed: JxHeadEntry[] = [
    { attributes: { content: "d", name: "description" }, tagName: "meta" },
    { attributes: { content: "t", property: "og:title" }, tagName: "meta" },
    { attributes: { href: "/f.ico", rel: "icon" }, tagName: "link" },
  ];
  const fonts: JxHeadEntry[] = [
    {
      attributes: {
        href: "https://fonts.googleapis.com/css2?family=Inter&display=swap",
        rel: "stylesheet",
      },
      tagName: "link",
    },
    { attributes: { href: "https://fonts.googleapis.com", rel: "preconnect" }, tagName: "link" },
    {
      attributes: { crossorigin: "", href: "https://fonts.gstatic.com", rel: "preconnect" },
      tagName: "link",
    },
  ];
  const custom: JxHeadEntry[] = [
    { attributes: { charset: "utf8" }, tagName: "meta" },
    { attributes: { src: "/app.js" }, tagName: "script" },
    { attributes: { href: "/c", rel: "canonical" }, tagName: "link" },
    { attributes: { content: "Jx", name: "generator" }, tagName: "meta" },
    { attributes: { content: "x", property: "og:custom" }, tagName: "meta" },
    { tagName: "style", textContent: ".a{color:red}" },
  ];

  /** The custom-tag rows, as the pair of strings each one prints. */
  function tags(host: HTMLElement): { name: string; value: string }[] {
    return [...section(host, "custom")!.querySelectorAll('[part="tag-row"]')].map((r) => ({
      name: r.querySelector('[part="tag-name"]')?.textContent ?? "",
      value: r.querySelector('[part="tag-value"]')?.textContent ?? "",
    }));
  }

  test("filters managed and font entries and labels each custom entry", async () => {
    const drawn = await draw({ $head: [...managed, ...fonts, ...custom], tagName: "div" });
    expect(section(drawn.host, "custom")!.querySelector('[part="count"]')?.textContent).toBe("6");
    expect(tags(drawn.host)).toEqual([
      { name: '<meta charset="utf8">', value: "" },
      { name: '<script src="/app.js">', value: "/app.js" },
      { name: '<link rel="canonical">', value: "/c" },
      { name: '<meta name="generator">', value: "Jx" },
      { name: '<meta property="og:custom">', value: "x" },
      { name: "<style>", value: ".a{color:red}" },
    ]);
  });

  test("a JSON-LD block is listed by its type", async () => {
    const block: JxHeadEntry = {
      attributes: { type: "application/ld+json" },
      tagName: "script",
      textContent: { "@type": "BlogPosting" },
    };
    const drawn = await draw({ $head: [block], tagName: "div" });
    expect(tags(drawn.host)).toEqual([
      { name: '<script type="application/ld+json">', value: "BlogPosting" },
    ]);
  });

  test("an entry without a tagName is labelled unknown", async () => {
    const headless: Partial<JxHeadEntry> = { textContent: "?" };
    /* SAFETY: deliberately malformed — a `$head` entry as a hand-edited file can hold it, with no
       tagName. The panel's labeller treats tagName as possibly absent, which is what is under test;
       nothing here reads the entry as a well-formed one. */
    const drawn = await draw({ $head: [headless as JxHeadEntry], tagName: "div" });
    expect(tags(drawn.host)[0]?.name).toBe("unknown");
  });

  test("says what custom tags are for when there are none", async () => {
    const drawn = await draw({ $head: [...managed], tagName: "div" });
    const band = section(drawn.host, "custom")!;
    expect(band.querySelector('[part="empty"]')?.textContent).toContain(
      "Custom tags add your own meta, link and script elements",
    );
    expect(band.querySelector('[part="count"]')?.textContent).toBe("0");
  });

  test("Remove splices the entry it names and re-renders the left panel", async () => {
    const drawn = await draw({ $head: [...custom], tagName: "div" });
    const first = section(drawn.host, "custom")!.querySelector('[part="tag-row"]')!;
    // The button says which tag it takes away, so a screen reader is not left counting rows.
    expect(
      first.querySelector('[part="remove"] [part="control"]')?.getAttribute("aria-label"),
    ).toBe('Remove <meta charset="utf8">');
    pointer(first.querySelector('[part="remove"]')!, "click");
    expect(drawn.doc.$head).toHaveLength(5);
    expect(drawn.doc.$head?.some((e) => e.attributes?.charset === "utf8")).toBe(false);
    expect(drawn.leftPanelRenders).toBe(1);
  });
});

// ─── Add custom tag form ──────────────────────────────────────────────────────

describe("add custom tag form", () => {
  /** One field of the add form, by the half of the entry it holds. */
  function draft(host: HTMLElement, name: string): HTMLInputElement | HTMLSelectElement {
    const el = host.querySelector(
      `[part="add"] [data-field="${name}"] [part="input"], [part="add"] [data-field="${name}"] [part="control"]`,
    );
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) {
      throw new TypeError(`the add form draws no ${name} control`);
    }
    return el;
  }

  function type(host: HTMLElement, name: string, value: string): void {
    const el = draft(host, name);
    el.value = value;
    el.dispatchEvent(new Event(name === "tag" ? "change" : "input", { bubbles: true }));
  }

  test("adds a meta entry by default and clears the typed fields", async () => {
    const drawn = await draw({ tagName: "div" });
    type(drawn.host, "attr", "author");
    type(drawn.host, "value", "Jane");
    await flush(2);
    pointer(drawn.host.querySelector('[part="add-button"]')!, "click");
    expect(drawn.doc.$head).toEqual([
      { attributes: { content: "Jane", name: "author" }, tagName: "meta" },
    ]);
    await flush(2);
    expect(draft(drawn.host, "attr").value).toBe("");
    expect(draft(drawn.host, "value").value).toBe("");
    expect(drawn.leftPanelRenders).toBe(1);
  });

  test("adds link and script entries with the right attribute mapping", async () => {
    const drawn = await draw({ tagName: "div" });
    const add = () => pointer(drawn.host.querySelector('[part="add-button"]')!, "click");

    type(drawn.host, "tag", "link");
    type(drawn.host, "attr", "preload");
    type(drawn.host, "value", "/x.css");
    await flush(2);
    add();
    expect(drawn.doc.$head?.at(-1)).toEqual({
      attributes: { href: "/x.css", rel: "preload" },
      tagName: "link",
    });

    await flush(2);
    type(drawn.host, "tag", "script");
    type(drawn.host, "attr", "src");
    type(drawn.host, "value", "/x.js");
    await flush(2);
    add();
    expect(drawn.doc.$head?.at(-1)).toEqual({
      attributes: { src: "/x.js" },
      tagName: "script",
    });
  });

  test("Enter in either field adds the entry", async () => {
    const drawn = await draw({ tagName: "div" });
    type(drawn.host, "attr", "robots");
    type(drawn.host, "value", "noindex");
    await flush(2);
    draft(drawn.host, "value").dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
    );
    expect(drawn.doc.$head).toEqual([
      { attributes: { content: "noindex", name: "robots" }, tagName: "meta" },
    ]);
  });

  test("does nothing when the attribute or the value is missing", async () => {
    const drawn = await draw({ tagName: "div" });
    type(drawn.host, "attr", "only-attr");
    type(drawn.host, "value", "  ");
    await flush(2);
    pointer(drawn.host.querySelector('[part="add-button"]')!, "click");
    expect(drawn.doc.$head).toBeUndefined();
    expect(drawn.mutations).toBe(0);
  });
});

// ─── Layout section ───────────────────────────────────────────────────────────

function layoutDirEntries(): DirEntry[] {
  return [
    { name: "main-layout.json", path: "layouts/main-layout.json", type: "file" },
    { name: "blog.json", path: "layouts/blog.json", type: "file" },
    { name: "partials", path: "layouts/partials", type: "directory" },
    { name: "notes.txt", path: "layouts/notes.txt", type: "file" },
  ];
}

function setupSitePage(documentPath = "pages/about.json", files: Record<string, string> = {}) {
  const counters = { layoutLists: 0 };
  installMockPlatform(
    {
      listDirectory: async (dir: string) => {
        if (dir === "layouts") {
          counters.layoutLists += 1;
          return layoutDirEntries();
        }
        return [];
      },
    },
    files,
  );
  resetStudioState({
    isSiteProject: true,
    projectConfig: { defaults: { layout: "./layouts/main-layout.json" } },
  });
  resetWorkspaceWithTab(undefined, { documentPath });
  return counters;
}

describe("layout section", () => {
  test("absent for non-site projects and non-page paths", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    resetWorkspaceWithTab(undefined, { documentPath: "components/x.json" });
    let drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "layout")).toBeNull();

    resetStudioState({ isSiteProject: false, projectConfig: {} });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/x.json" });
    drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "layout")).toBeNull();
  });

  test("first paint kicks off the layout listing; the next one shows the picker", async () => {
    const counters = setupSitePage();
    const first = await draw({ tagName: "div" });
    expect(section(first.host, "layout")).toBeNull(); // Still loading
    await flush();
    expect(counters.layoutLists).toBe(1);

    const second = await draw({ tagName: "div" });
    const layout = section(second.host, "layout")!;
    expect(options(layout, "layout")).toEqual([
      "Default (Main Layout)",
      "None",
      "Main Layout",
      "Blog",
    ]); // Only .json files, prettified
    expect(control(layout, "layout").value).toBe("__default__");
  });

  test("works with ./pages/ prefixed paths and reflects explicit and false layouts", async () => {
    setupSitePage("./pages/about.json");
    await draw({ tagName: "div" });
    await flush();

    let drawn = await draw({ $layout: "./layouts/blog.json", tagName: "div" });
    expect(control(section(drawn.host, "layout")!, "layout").value).toBe("./layouts/blog.json");

    drawn = await draw({ $layout: false, tagName: "div" });
    expect(control(section(drawn.host, "layout")!, "layout").value).toBe("__none__");
  });

  test("picking writes $layout as a path, as false, or deletes it", async () => {
    setupSitePage();
    await draw({ tagName: "div" });
    await flush();
    const drawn = await draw({ tagName: "div" });
    const layout = section(drawn.host, "layout")!;

    setAndFire(layout, "layout", "./layouts/blog.json");
    expect(drawn.doc.$layout).toBe("./layouts/blog.json");
    setAndFire(layout, "layout", "__none__");
    expect(drawn.doc.$layout).toBe(false);
    setAndFire(layout, "layout", "__default__");
    expect("$layout" in drawn.doc).toBe(false);
  });

  /* A Markdown page's layout override is a frontmatter key. The mutation path used to rebuild only
     title, description and `$head` on its scratch object, so the picker's `$layout` landed nowhere
     and the page kept its old layout. */
  test("on a Markdown page the picker writes and reads frontmatter $layout", () => {
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { title: "About" };
    let rerenders = 0;
    const rerender = () => {
      rerenders += 1;
    };

    applyContentMutation(tab, rerender, (d) => {
      d.$layout = "./layouts/blog.json";
    });
    expect(tab.doc.content.frontmatter.$layout).toBe("./layouts/blog.json");
    expect(buildHeadDoc(tab.doc.document, tab.doc.content.frontmatter).$layout).toBe(
      "./layouts/blog.json",
    );

    applyContentMutation(tab, rerender, (d) => {
      d.$layout = false;
    });
    expect(tab.doc.content.frontmatter.$layout).toBe(false);

    applyContentMutation(tab, rerender, (d) => {
      delete d.$layout;
    });
    expect("$layout" in tab.doc.content.frontmatter).toBe(false);
    // A title edit leaves the layout alone.
    applyContentMutation(tab, rerender, (d) => {
      d.title = "About us";
    });
    expect(tab.doc.content.frontmatter).toEqual({ title: "About us" });
    expect(rerenders).toBe(4);
  });

  /* Storing the key was not enough: the canvas redraws when the document's root reference moves,
     and an in-place frontmatter write moved nothing, so the page kept drawing its old layout. The
     commit is a transaction now, which also makes it one undo step. */
  test("on a Markdown page a layout pick redraws the canvas and undoes as one step", async () => {
    const { undo } = await import("../src/tabs/transact");
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { title: "About" };
    tab.doc.dirty = false;
    const rootBefore = tab.doc.document;

    applyContentMutation(
      tab,
      () => {},
      (d) => {
        d.$layout = "./layouts/blog.json";
      },
    );
    expect(tab.doc.document).not.toBe(rootBefore);
    expect(tab.doc.dirty).toBe(true);

    undo(tab);
    expect("$layout" in tab.doc.content.frontmatter).toBe(false);
    expect(tab.doc.content.frontmatter.title).toBe("About");
  });

  test("a content mutation that changes nothing records nothing and leaves the page clean", () => {
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { $layout: false, title: "About" };
    tab.doc.dirty = false;
    const rootBefore = tab.doc.document;
    const historyBefore = tab.history.snapshots.length;
    let rerenders = 0;

    applyContentMutation(
      tab,
      () => {
        rerenders += 1;
      },
      (d) => {
        d.title = "About";
      },
    );
    expect(tab.doc.document).toBe(rootBefore);
    expect(tab.doc.dirty).toBe(false);
    expect(tab.history.snapshots.length).toBe(historyBefore);
    expect(rerenders).toBe(1);
  });

  test("Edit template opens the layout the page is drawn in, and is absent with none", async () => {
    setupSitePage();
    await draw({ tagName: "div" });
    await flush();
    openedFiles.length = 0;

    const pressAction = (host: HTMLElement) => {
      const button = section(host, "layout")!.querySelector<HTMLElement>('[part="row-action"]');
      expect(button?.textContent).toContain("Edit template");
      button!.click();
    };
    const byDefault = await draw({ tagName: "div" });
    pressAction(byDefault.host);
    const own = await draw({ $layout: "./layouts/blog.json", tagName: "div" });
    pressAction(own.host);
    await flush();
    expect(openedFiles).toEqual(["layouts/main-layout.json", "layouts/blog.json"]);

    const none = await draw({ $layout: false, tagName: "div" });
    expect(section(none.host, "layout")!.querySelector('[part="row-action"]')).toBeNull();
  });

  test("a page states its URL, derived from its file, and a non-page has none", async () => {
    setupSitePage("pages/blog/index.json");
    const drawn = await draw({ tagName: "div" });
    const url = section(drawn.host, "page")!.querySelector<HTMLElement>('[part="readout"]');
    expect(url?.textContent).toBe("/blog");
    expect(url?.getAttribute("aria-label")).toBe("URL");

    resetWorkspaceWithTab(undefined, { documentPath: "layouts/base.json" });
    const layoutDoc = await draw({ tagName: "div" });
    // A template has no address, Title or Language, so the section is not drawn at all.
    expect(section(layoutDoc.host, "page")).toBeNull();
  });

  test("the clear dot removes an explicit $layout", async () => {
    setupSitePage();
    await draw({ tagName: "div" });
    await flush();
    const drawn = await draw({ $layout: "./layouts/blog.json", tagName: "div" });
    clearRow(section(drawn.host, "layout")!, "layout");
    expect(drawn.doc.$layout).toBeUndefined();
  });

  test("a listing failure falls back to an empty layout list", async () => {
    installMockPlatform({
      listDirectory: async () => {
        throw new Error("boom");
      },
    });
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/p.json" });
    await draw({ tagName: "div" });
    await flush();
    const drawn = await draw({ tagName: "div" });
    // No default label without config.
    expect(options(section(drawn.host, "layout")!, "layout")).toEqual(["Default", "None"]);
  });

  test("invalidateLayoutPickerCache forces a reload on the next paint", async () => {
    const counters = setupSitePage();
    await draw({ tagName: "div" });
    await flush();
    invalidateLayoutPickerCache();
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "layout")).toBeNull(); // Loading again
    await flush();
    expect(counters.layoutLists).toBe(2);
  });
});

// ─── Frontmatter section ──────────────────────────────────────────────────────

const FM_SCHEMA = {
  properties: {
    category: { enum: ["news", "guide"] },
    date: { format: "date", type: "string" },
    description: { type: "string" },
    draft: { type: "boolean" },
    hero: { format: "image", type: "string" },
    tags: { type: "array" },
    title: { type: "string" },
    weight: { type: "number" },
  },
  required: ["description"],
};

function setupContentTab(
  frontmatter: FormatFrontmatter,
  withSchema = true,
  documentPath = "posts/hello.json",
) {
  installMockPlatform();
  resetStudioState({
    projectConfig: withSchema
      ? { content: { posts: { format: "json", schema: FM_SCHEMA, source: "./posts" } } }
      : {},
  });
  closeAllTabs();
  const tab = resetWorkspaceWithTab(undefined, { documentPath });
  tab.doc.mode = "content";
  tab.doc.content.frontmatter = frontmatter;
  return tab;
}

describe("frontmatter section", () => {
  test("hidden in component mode even when frontmatter exists", async () => {
    const tab = setupContentTab({ description: "x" });
    tab.doc.mode = "component";
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "frontmatter")).toBeNull();
  });

  test("a key with no schema shows a number or a list it holds, and keeps its type", async () => {
    const tab = setupContentTab({ rank: 7, cities: ["York", "Ephrata"] }, false);
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    expect(widget(fm, "rank").tagName.toLowerCase()).toBe("jx-number-field");
    expect(control(fm, "rank").value).toBe("7");
    expect(control(fm, "cities").value).toBe("York, Ephrata");
    setAndFire(fm, "rank", "8");
    expect(tab.doc.content.frontmatter.rank).toBe(8);
    setAndFire(fm, "cities", "York, Lititz");
    expect(tab.doc.content.frontmatter.cities).toEqual(["York", "Lititz"]);
  });

  test("schema-driven fields draw type-specific controls and the required marker", async () => {
    setupContentTab({ draft: true, extra: "loose", tags: ["a", "b"], title: "skip me" });
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    expect(heading(drawn.host, "frontmatter")).toBe("Frontmatter (posts)");
    expect(fm.querySelector('[data-prop="title"]')).toBeNull(); // Reserved by the Title row
    expect(widget(fm, "draft").tagName.toLowerCase()).toBe("jx-checkbox");
    expect(control(fm, "tags").value).toBe("a, b");
    expect(widget(fm, "category").tagName.toLowerCase()).toBe("jx-select");
    expect(options(fm, "category")).toEqual(["—", "news", "guide"]);
    expect(row(fm, "hero").querySelector('[part="media"]')).not.toBeNull();
    expect(widget(fm, "weight").tagName.toLowerCase()).toBe("jx-number-field");
    expect(control(fm, "date").getAttribute("placeholder")).toBe("YYYY-MM-DD");
    expect(row(fm, "description").querySelector('[part="row-name"]')?.textContent).toBe(
      "Description *",
    );
    // A loose frontmatter key not in the schema still draws as a string field.
    expect(control(fm, "extra").value).toBe("loose");
  });

  test("matches the content type when the document path uses Windows backslashes", async () => {
    // The desktop platform on Windows hands the studio backslash paths.
    // Format-driven controls (e.g. the image picker) must still resolve from the schema.
    setupContentTab({ hero: "x.png" }, true, String.raw`posts\hello.json`);
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    expect(heading(drawn.host, "frontmatter")).toBe("Frontmatter (posts)");
    expect(row(fm, "hero").querySelector('[part="media"]')).not.toBeNull();
  });

  test("the checkbox toggles boolean frontmatter; unchecking deletes the field", async () => {
    const tab = setupContentTab({});
    const drawn = await draw({ tagName: "div" });
    const box = control(section(drawn.host, "frontmatter")!, "draft");
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(tab.doc.content.frontmatter.draft).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect("draft" in tab.doc.content.frontmatter).toBe(false);
  });

  test("an array field parses comma-separated input and clears on empty", async () => {
    const tab = setupContentTab({});
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    setAndFire(fm, "tags", "x, y ,, z");
    expect(tab.doc.content.frontmatter.tags).toEqual(["x", "y", "z"]);
    setAndFire(fm, "tags", "");
    expect("tags" in tab.doc.content.frontmatter).toBe(false);
  });

  test("an array item holding a comma stays one item when another is edited", async () => {
    const tab = setupContentTab({ tags: ["Smith, John", "news"] });
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    expect(control(fm, "tags").value).toBe('"Smith, John", news');
    setAndFire(fm, "tags", '"Smith, John", guides');
    expect(tab.doc.content.frontmatter.tags).toEqual(["Smith, John", "guides"]);
  });

  test("an enum picker sets and clears the field", async () => {
    const tab = setupContentTab({ category: "news" });
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    setAndFire(fm, "category", "guide");
    expect(tab.doc.content.frontmatter.category).toBe("guide");
    setAndFire(fm, "category", "");
    expect("category" in tab.doc.content.frontmatter).toBe(false);
  });

  test("a number field commits numbers and deletes on empty or NaN", async () => {
    const tab = setupContentTab({ weight: 1 });
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    setAndFire(fm, "weight", "42");
    expect(tab.doc.content.frontmatter.weight).toBe(42);
    setAndFire(fm, "weight", "");
    expect("weight" in tab.doc.content.frontmatter).toBe(false);
    setAndFire(fm, "weight", "abc");
    expect("weight" in tab.doc.content.frontmatter).toBe(false);
  });

  test("a number field that cannot read its text keeps the held value", async () => {
    const tab = setupContentTab({ weight: 7 });
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    const input = fm.querySelector('jx-number-field [part="input"]')!;
    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true } });
    setAndFire(fm, "weight", "");
    expect(tab.doc.content.frontmatter.weight).toBe(7);
  });

  test("a string field commits text; the clear dot deletes the value", async () => {
    const tab = setupContentTab({ description: "old" });
    const drawn = await draw({ tagName: "div" });
    setAndFire(section(drawn.host, "frontmatter")!, "description", "fresh");
    expect(tab.doc.content.frontmatter.description).toBe("fresh");

    // Repaint to get a dot bound to the new value, then clear it.
    const second = await draw({ tagName: "div" });
    clearRow(section(second.host, "frontmatter")!, "description");
    expect("description" in tab.doc.content.frontmatter).toBe(false);
  });

  test("without a schema, fields are inferred from the frontmatter values", async () => {
    setupContentTab(
      {
        $hidden: "skip",
        coverUrl: "/a.png",
        published: false,
        publishDate: "2026-01-01",
        title: "skip",
      },
      false,
    );
    const drawn = await draw({ tagName: "div" });
    const fm = section(drawn.host, "frontmatter")!;
    expect(heading(drawn.host, "frontmatter")).toBe("Frontmatter");
    expect(widget(fm, "published").tagName.toLowerCase()).toBe("jx-checkbox");
    expect(row(fm, "publishDate").querySelector('[part="row-name"]')?.textContent).toBe(
      "Publish Date",
    );
    expect(row(fm, "coverUrl").querySelector('[part="row-name"]')?.textContent).toBe("Cover URL");
    expect(fm.querySelector('[data-prop="$hidden"]')).toBeNull();
    expect(fm.querySelector('[data-prop="title"]')).toBeNull();
  });

  test("the section is omitted entirely with no schema and no displayable fields", async () => {
    setupContentTab({ $internal: "x", title: "only reserved" }, false);
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "frontmatter")).toBeNull();
  });
});

// ─── The panel record, and which document it is drawn for ────────────────────

/*
 * The Page panel is the Inspector's Page tab now (§6): the dock hands `bindPageHost` the leaf's body
 * host and `renderPageTab` draws the FOCUSED document into it. What these assert is which document
 * it draws and where a commit lands; `right-panel.test.ts` covers the dock's own routing.
 */
describe("the Inspector's Page tab", () => {
  /** Hand the tab a host the dock would have created, and let it draw the focused document. */
  async function paint(): Promise<HTMLElement> {
    const body = document.createElement("div");
    document.body.append(body);
    bindPageHost(body);
    await flush(4);
    return body;
  }

  afterEach(() => {
    bindPageHost(null);
  });

  test("its title says what the document is (§6)", () => {
    expect(pageTabTitle("pages/about.json")).toBe("Page");
    expect(pageTabTitle("pages/blog/[slug].json")).toBe("Page");
    expect(pageTabTitle("layouts/base.json")).toBe("Template");
    expect(pageTabTitle("components/site-card.json")).toBe("Component");
    expect(pageTabTitle("notes/readme.md")).toBe("Document");
    expect(pageTabTitle(null)).toBe("Document");
  });

  test("a file a collection owns is an Entry", () => {
    resetStudioState();
    setProjectState({
      dirs: new Map(),
      expanded: new Set(),
      isSiteProject: true,
      name: "Blog",
      projectConfig: { content: { posts: { format: "markdown", source: "./content/posts" } } },
      projectDirs: [],
      projectRoot: ".",
      searchQuery: "",
      selectedPath: null,
    });
    expect(pageTabTitle("content/posts/hello.md")).toBe("Entry");
    setProjectState(null);
  });

  test("with no document open it draws nothing, and a document arriving draws it", async () => {
    resetStudioState();
    closeAllTabs();
    const body = await paint();
    expect(body.querySelector('[data-section="page"]')).toBeNull();
    resetWorkspaceWithTab(undefined, { documentPath: "pages/a.json" });
    renderPageTab();
    await flush(4);
    expect(body.querySelector('[data-section="page"]')).not.toBeNull();
    closeAllTabs();
    renderPageTab();
    await flush(4);
    expect(body.querySelector('[data-section="page"]')).toBeNull();
  });

  test("a Markdown page's frontmatter description is its one Description, read and written there", async () => {
    resetStudioState();
    setProjectState({
      dirs: new Map(),
      expanded: new Set(),
      isSiteProject: true,
      name: "Rental",
      projectConfig: {},
      projectDirs: [],
      projectRoot: ".",
      searchQuery: "",
      selectedPath: null,
    });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/index.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { description: "Equipment rental in Manheim", title: "Home" };
    const body = await paint();
    // Listed once: not again as a frontmatter field beside the Page section's row.
    expect(body.querySelectorAll('[data-prop="description"]')).toHaveLength(1);
    const page = section(body, "search")!;
    expect(control(page, "description").value).toBe("Equipment rental in Manheim");
    setAndFire(page, "description", "  Excavators and loaders  ");
    expect(tab.doc.content.frontmatter.description).toBe("Excavators and loaders");
    // Written where the build reads it, not into a second store the property would shadow.
    expect(tab.doc.content.frontmatter.$head).toBeUndefined();
    // And the search preview judges the page on it: no "no description reaches this page".
    const preview = seoPreviewFor(tab, buildHeadDoc(tab.doc.document, tab.doc.content.frontmatter));
    expect(seoField(preview, "description").value).toBe("Excavators and loaders");
    expect(preview.warnings.map((w) => w.id)).not.toContain("description-missing");
    setProjectState(null);
  });

  test("a page whose head states a description keeps editing the head's, which is the one that wins", () => {
    const doc: JxMutableNode = {
      $head: [{ attributes: { content: "meta", name: "description" }, tagName: "meta" }],
      description: "shadowed",
      tagName: "main",
    };
    expect(pageDescription(doc)).toBe("meta");
    setPageDescription(doc, "new meta");
    expect(pageDescription(doc)).toBe("new meta");
    expect(doc.description).toBe("shadowed");
    // A page with neither gets the meta, as a JSON page always has.
    const bare: JxMutableNode = { tagName: "main" };
    setPageDescription(bare, "fresh");
    expect(bare.description).toBeUndefined();
    expect(pageDescription(bare)).toBe("fresh");
    // A property-only page clears by removing the property.
    const property: JxMutableNode = { description: "x", tagName: "main" };
    setPageDescription(property, "");
    expect("description" in property).toBe(false);
  });

  test("only a page reserves description: a component's is its own field", () => {
    resetStudioState();
    setProjectState({
      dirs: new Map(),
      expanded: new Set(),
      isSiteProject: true,
      name: "Rental",
      projectConfig: {},
      projectDirs: [],
      projectRoot: ".",
      searchQuery: "",
      selectedPath: null,
    });
    const page = resetWorkspaceWithTab(undefined, { documentPath: "pages/index.md" });
    expect([...reservedFmKeys(page)].toSorted()).toEqual(["description", "title"]);
    const layout = resetWorkspaceWithTab(undefined, { documentPath: "layouts/base.md" });
    expect([...reservedFmKeys(layout)]).toEqual(["title"]);
    setProjectState(null);
  });

  test("a component has no page form: it says so, and its one verb selects the root", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "components/pricing-card.json" });
    const body = await paint();
    expect(body.querySelector('[data-section="page"]')).toBeNull();
    expect(body.textContent).toContain(COMPONENT_TAB_MESSAGE);
    const action = [...body.querySelectorAll<HTMLElement>("jx-button")].find((el) =>
      el.textContent.includes("Edit tag and props"),
    );
    expect(action).toBeTruthy();
    action!.click();
    expect(tab.session.selection).toEqual([[]]);
    expect(tab.session.ui.rightTab).toBe("properties");

    // A repaint keeps the standing state; a page arriving puts the page form back.
    const standing = body.firstChild;
    renderPageTab();
    expect(body.firstChild).toBe(standing);
    resetWorkspaceWithTab(undefined, { documentPath: "pages/a.json" });
    renderPageTab();
    await flush(4);
    expect(body.querySelector('[data-section="page"]')).not.toBeNull();
    expect(body.textContent).not.toContain(COMPONENT_TAB_MESSAGE);
  });

  test("a grid's tab offers no title to type into", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "stock.csv" });
    // A record opened from a CSV adds its entry view in front of the grid.
    tab.capabilities.modes = ["entry", "grid", "source"];
    const body = await paint();
    expect(body.textContent).toContain(GRID_TAB_MESSAGE);
    expect(body.querySelector('[data-section="page"]')).toBeNull();
  });

  test("letting the host go takes the surface out of it", async () => {
    resetStudioState();
    resetWorkspaceWithTab(undefined, { documentPath: "pages/a.json" });
    const body = await paint();
    expect(body.querySelector('[data-section="page"]')).not.toBeNull();
    bindPageHost(null);
    expect(body.children).toHaveLength(0);
  });

  test("a JSON document is drawn from its root node and transacts mutations directly", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/a.json" });
    const body = await paint();
    const page = body.querySelector<HTMLElement>('[data-section="page"]')!;
    setAndFire(page, "title", "Page title");
    expect(tab.doc.document.title).toBe("Page title");
    expect(tab.doc.dirty).toBe(true);
  });

  test("a content document is drawn from its frontmatter title and $head", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "posts/a.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = {
      $head: [{ attributes: { content: "d", name: "description" }, tagName: "meta" }],
      title: "FM Title",
    };
    const body = await paint();
    const page = body.querySelector<HTMLElement>('[data-section="page"]')!;
    expect(control(page, "title").value).toBe("FM Title");
    const search = body.querySelector<HTMLElement>('[data-section="search"]')!;
    expect(control(search, "description").value).toBe("d");
  });

  test("a content document's title and $head are committed into its frontmatter", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "posts/b.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { title: "Old" };
    const body = await paint();
    const page = body.querySelector<HTMLElement>('[data-section="page"]')!;
    setAndFire(page, "title", "New");
    expect(tab.doc.content.frontmatter.title).toBe("New");
    setAndFire(body.querySelector<HTMLElement>('[data-section="search"]')!, "description", "Fresh");
    expect(tab.doc.content.frontmatter.$head).toEqual([
      { attributes: { content: "Fresh", name: "description" }, tagName: "meta" },
    ]);
    expect(tab.doc.dirty).toBe(true);
  });

  test("emptying the last $head entry clears the frontmatter key rather than leaving []", async () => {
    resetStudioState();
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "posts/c.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = {
      $head: [{ attributes: { content: "x", name: "description" }, tagName: "meta" }],
      title: "Same",
    };
    const body = await paint();
    const search = body.querySelector<HTMLElement>('[data-section="search"]')!;
    setAndFire(search, "description", "");
    expect(tab.doc.content.frontmatter.$head).toBeUndefined();
    expect(tab.doc.content.frontmatter.title).toBe("Same");
  });
});

// ─── The merged `$head`, as a preview model ───────────────────────────────────

/**
 * The half of the SEO block that has no DOM: resolving what actually reaches the browser out of
 * site → layout → page, and naming the layer it came from.
 *
 * These assertions are the contract with `packages/compiler/src/site/head-merger.ts`. Studio does
 * not depend on `@jxsuite/compiler`, so nothing mechanical keeps the two in step — this is what
 * fails if the merger's precedence, its `<title>` handling or its canonical rule ever changes.
 */

const meta = (attr: MetaKeyAttribute, key: string, content: string): JxHeadEntry => ({
  attributes: { [attr]: key, content },
  tagName: "meta",
});

function layers(over: Partial<HeadLayers> = {}): HeadLayers {
  return { layouts: [], page: [], site: [], ...over };
}

function warningIds(preview: SeoPreview): string[] {
  return preview.warnings.map((w) => w.id);
}

describe("resolveMetaField — later layer wins, and says which one spoke", () => {
  test("the page's own entry is `set here`, with no donor to name", () => {
    const field = resolveMetaField(
      layers({
        page: [meta("name", "description", "the page")],
        site: [meta("name", "description", "the site")],
      }),
      "name",
      "description",
    );
    expect(field).toEqual({ donor: null, source: "page", value: "the page" });
  });

  test("a layout entry is inherited from the layout, by name", () => {
    const field = resolveMetaField(
      layers({
        layouts: [{ entries: [meta("name", "description", "from base")], name: "Base" }],
      }),
      "name",
      "description",
    );
    expect(field).toEqual({ donor: "Base", source: "layout", value: "from base" });
  });

  test("an unnamed layout still names itself as something", () => {
    const field = resolveMetaField(
      layers({ layouts: [{ entries: [meta("name", "description", "x")], name: null }] }),
      "name",
      "description",
    );
    expect(field.donor).toBe("the layout");
  });

  test("the innermost layout that sets a key is its donor", () => {
    const outer = { entries: [meta("name", "description", "from base")], name: "Base" };
    const inner = { entries: [meta("name", "description", "from post")], name: "Blog Post" };
    expect(resolveMetaField(layers({ layouts: [outer, inner] }), "name", "description")).toEqual({
      donor: "Blog Post",
      source: "layout",
      value: "from post",
    });
    const silent = { entries: [meta("property", "og:title", "t")], name: "Blog Post" };
    expect(resolveMetaField(layers({ layouts: [outer, silent] }), "name", "description")).toEqual({
      donor: "Base",
      source: "layout",
      value: "from base",
    });
  });

  test("a site entry is inherited from Site head", () => {
    const field = resolveMetaField(
      layers({ site: [meta("property", "og:image", "/card.png")] }),
      "property",
      "og:image",
    );
    expect(field).toEqual({ donor: "Site head", source: "site", value: "/card.png" });
  });

  test("nothing anywhere resolves to `none`, not to an empty page value", () => {
    expect(resolveMetaField(layers(), "name", "description").source).toBe("none");
  });

  test("the LAST entry in a layer wins — the merger folds a layer into a keyed map in order", () => {
    const field = resolveMetaField(
      layers({
        page: [meta("name", "description", "first"), meta("name", "description", "second")],
      }),
      "name",
      "description",
    );
    expect(field.value).toBe("second");
  });

  test("an empty page entry SHADOWS the site's, because the merged map is keyed", () => {
    const field = resolveMetaField(
      layers({
        page: [meta("name", "description", "")],
        site: [meta("name", "description", "the site")],
      }),
      "name",
      "description",
    );
    expect(field).toEqual({ donor: null, source: "page", value: "" });
  });
});

describe("resolveTitleField — page title, then the site name, then the build", () => {
  test("the page's title wins and is trimmed", () => {
    expect(resolveTitleField("  Hello  ", "Acme")).toEqual({
      donor: null,
      source: "page",
      value: "Hello",
    });
  });

  test("a blank page title falls through to the site name", () => {
    expect(resolveTitleField("   ", "Acme")).toEqual({
      donor: "Site name",
      source: "site",
      value: "Acme",
    });
  });

  test("with neither, the build supplies one and is named as the donor", () => {
    expect(resolveTitleField("")).toEqual({
      donor: "the build",
      source: "build",
      value: BUILD_FALLBACK_TITLE,
    });
    expect(resolveTitleField("", "   ")).toEqual({
      donor: "the build",
      source: "build",
      value: BUILD_FALLBACK_TITLE,
    });
  });
});

describe("resolveSeoUrl — the canonical the build would emit, or the honest absence", () => {
  test("a site URL and a route produce a breadcrumb, a host and an href", () => {
    expect(resolveSeoUrl("/blog/hello", "https://example.com")).toEqual({
      crumb: "example.com › blog › hello",
      host: "example.com",
      href: "https://example.com/blog/hello",
    });
  });

  test("the site root is just the host", () => {
    expect(resolveSeoUrl("/", "https://example.com").crumb).toBe("example.com");
  });

  test("no site URL means no canonical — the build emits none either", () => {
    expect(resolveSeoUrl("/blog/hello")).toEqual({
      crumb: "/blog/hello",
      host: "",
      href: null,
    });
  });

  test("a document with no route (not a page) has no canonical", () => {
    expect(resolveSeoUrl(null, "https://example.com")).toEqual({
      crumb: "/",
      host: "",
      href: null,
    });
  });

  test("a malformed site URL degrades to the route instead of throwing", () => {
    expect(resolveSeoUrl("/about", "not a url")).toEqual({
      crumb: "/about",
      host: "",
      href: null,
    });
  });
});

describe("buildSeoPreview — the six fields, in render order, with their budgets", () => {
  test("every previewed key is present, once, with the limit that applies to it", () => {
    const preview = buildSeoPreview(layers(), { pageTitle: "T", route: "/" });
    expect(preview.fields.map((f) => f.key)).toEqual([
      "title",
      "description",
      "og:title",
      "og:description",
      "og:image",
      "og:type",
    ]);
    expect(preview.fields.map((f) => f.limit)).toEqual([60, 160, 60, 200, null, null]);
  });

  test("seoField looks a key up, and invents an unsupplied one rather than throwing", () => {
    const preview = buildSeoPreview(layers(), { pageTitle: "T", route: "/" });
    expect(seoField(preview, "title").value).toBe("T");
    expect(seoField(preview, "twitter:card")).toEqual({
      donor: null,
      key: "twitter:card",
      label: "twitter:card",
      limit: null,
      source: "none",
      value: "",
    });
  });
});

describe("structured data in the preview", () => {
  const block = (textContent: JsonObject | string): JxHeadEntry => ({
    attributes: { type: "application/ld+json" },
    tagName: "script",
    textContent,
  });

  test("the preview carries the page's structured data and the inherited blocks", () => {
    const preview = buildSeoPreview(
      layers({
        layouts: [{ entries: [block({ "@type": "WebSite" })], name: "Base" }],
        page: [block({ "@type": "Article", headline: "H" })],
        site: [block({ "@type": "Organization" })],
      }),
      { pageTitle: "T", route: "/" },
    );
    expect(preview.structuredData.page.type).toBe("Article");
    expect(preview.structuredData.page.values.headline).toBe("H");
    expect(preview.structuredData.inherited).toEqual([
      { donor: "Site head", label: "Organization" },
      { donor: "Base", label: "WebSite" },
    ]);
  });

  test("structured-data warnings follow the head warnings", () => {
    const preview = buildSeoPreview(
      layers({
        page: [
          { tagName: "title", textContent: "ignored" },
          block("{"),
          block({ "@type": "Event" }),
        ],
      }),
      { pageTitle: "T", route: "/" },
    );
    const ids = preview.warnings.map((w) => w.id);
    expect(ids.indexOf("head-title-ignored")).toBeLessThan(ids.indexOf("structured-data-invalid"));
    expect(ids.slice(-4)).toEqual([
      "structured-data-invalid",
      "structured-data-name-missing",
      "structured-data-startDate-missing",
      "structured-data-location-missing",
    ]);
  });
});

describe("seoWarnings — named consequences, never a total", () => {
  const full = () =>
    layers({
      page: [
        meta("name", "description", "A real description."),
        meta("property", "og:title", "Card title"),
        meta("property", "og:description", "Card summary."),
        meta("property", "og:image", "/card.png"),
      ],
    });

  test("a fully-described page with a site URL raises nothing at all", () => {
    const preview = buildSeoPreview(full(), {
      pageTitle: "Hello",
      route: "/hello",
      siteUrl: "https://example.com",
    });
    expect(preview.warnings).toEqual([]);
  });

  test("a page that INHERITS its description is never told it has none", () => {
    const inherited = buildSeoPreview(
      layers({
        page: [
          meta("property", "og:title", "t"),
          meta("property", "og:description", "d"),
          meta("property", "og:image", "/i.png"),
        ],
        site: [meta("name", "description", "the site's own description")],
      }),
      { pageTitle: "Hello", route: "/hello", siteUrl: "https://example.com" },
    );
    expect(warningIds(inherited)).toEqual([]);
    expect(seoField(inherited, "description").source).toBe("site");
  });

  test("each absent field raises its own named warning, and they do not merge", () => {
    const preview = buildSeoPreview(layers(), { pageTitle: "Hello", route: "/hello" });
    expect(warningIds(preview)).toEqual([
      "description-missing",
      "og-title-missing",
      "og-description-missing",
      "og-image-missing",
      "site-url-missing",
    ]);
    expect(preview.warnings.map((w) => w.field)).toEqual([
      "description",
      "og:title",
      "og:description",
      "og:image",
      "url",
    ]);
  });

  test("no title anywhere names the string the build ships instead", () => {
    const preview = buildSeoPreview(full(), {
      pageTitle: "",
      route: "/hello",
      siteUrl: "https://example.com",
    });
    expect(warningIds(preview)).toEqual(["title-missing"]);
    expect(preview.warnings[0]!.message).toContain(BUILD_FALLBACK_TITLE);
  });

  test("a title inherited from the site name is NOT a missing title", () => {
    const preview = buildSeoPreview(full(), {
      pageTitle: "",
      route: "/hello",
      siteName: "Acme",
      siteUrl: "https://example.com",
    });
    expect(warningIds(preview)).toEqual([]);
    expect(seoField(preview, "title")).toMatchObject({ donor: "Site name", source: "site" });
  });

  test("over-budget fields are counted, not scored", () => {
    const long = layers({
      page: [
        meta("name", "description", "d".repeat(161)),
        meta("property", "og:title", "t"),
        meta("property", "og:description", "s"),
        meta("property", "og:image", "/i.png"),
      ],
    });
    const preview = buildSeoPreview(long, {
      pageTitle: "T".repeat(61),
      route: "/hello",
      siteUrl: "https://example.com",
    });
    expect(warningIds(preview)).toEqual(["title-long", "description-long"]);
    expect(preview.warnings[0]!.message).toBe("Title is 61 characters; headlines are cut near 60.");
    expect(preview.warnings[1]!.message).toBe(
      "Description is 161 characters; summaries are cut near 160.",
    );
    // Nothing sums them. The report IS the list.
    expect(Object.keys(preview)).toEqual(["fields", "url", "structuredData", "warnings"]);
  });

  test("an og:description over budget says `summaries`, matching its shape not its label", () => {
    const longSummary = "s".repeat(201);
    const page = [
      meta("name", "description", "d"),
      meta("property", "og:title", "t"),
      meta("property", "og:description", longSummary),
      meta("property", "og:image", "/i.png"),
    ];
    const preview = buildSeoPreview(layers({ page }), {
      pageTitle: "T",
      route: "/h",
      siteUrl: "https://example.com",
    });
    expect(preview.warnings[0]!.message).toBe(
      "Social description is 201 characters; summaries are cut near 200.",
    );
  });

  test("a <title> in any layer is reported as discarded — the merger overwrites it", () => {
    const title: JxHeadEntry = { tagName: "title", textContent: "x" };
    for (const layer of ["site", "layout", "page"] as const) {
      const over: Partial<HeadLayers> =
        layer === "layout"
          ? { layouts: [{ entries: [...full().page, title], name: "Base" }] }
          : { [layer]: [...full().page, title] };
      const preview = buildSeoPreview(layers({ ...full(), ...over }), {
        pageTitle: "Hello",
        route: "/hello",
        siteUrl: "https://example.com",
      });
      expect(warningIds(preview)).toContain("head-title-ignored");
    }
  });
});

// ─── The layout layer ─────────────────────────────────────────────────────────

describe("layoutHeadEntries — the one layer that lives in a file", () => {
  const LAYOUT = JSON.stringify({
    $head: [{ attributes: { content: "from the layout", name: "description" }, tagName: "div" }],
    tagName: "div",
  });

  function seedLayout(body = LAYOUT) {
    installMockPlatform({}, { "layouts/main-layout.json": body });
    resetStudioState({
      isSiteProject: true,
      projectConfig: { defaults: { layout: "./layouts/main-layout.json" } },
    });
    return resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
  }

  beforeEach(() => {
    invalidateLayoutCache();
    invalidateLayoutHeadCache();
  });

  test("a non-page document never reads a layout at all", () => {
    resetStudioState({ isSiteProject: false, projectConfig: {} });
    const tab = resetWorkspaceWithTab(undefined, {
      documentPath: "components/card.json",
    });
    expect(layoutHeadEntries(tab)).toEqual({ levels: [], name: null });
  });

  test("the first call is empty and schedules the read; the second has the entries", async () => {
    const tab = seedLayout();
    expect(layoutHeadEntries(tab)).toEqual({ levels: [], name: "Main Layout" });
    await flush();
    const resolved = layoutHeadEntries(tab);
    expect(resolved.name).toBe("Main Layout");
    expect(resolved.levels).toHaveLength(1);
    expect(resolved.levels[0]?.entries).toHaveLength(1);
  });

  test("an unreadable layout caches as empty rather than re-reading on every render", async () => {
    installMockPlatform();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { defaults: { layout: "./layouts/gone.json" } },
    });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
    layoutHeadEntries(tab);
    await flush();
    expect(layoutHeadEntries(tab).levels).toEqual([]);
  });

  test("a layout cycle caches as empty rather than hanging the preview", async () => {
    installMockPlatform(
      {},
      {
        "layouts/a.json": JSON.stringify({ $layout: "./layouts/b.json", tagName: "div" }),
        "layouts/b.json": JSON.stringify({ $layout: "./layouts/a.json", tagName: "div" }),
      },
    );
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
    layoutHeadEntries(tab, "./layouts/a.json");
    await flush();
    expect(layoutHeadEntries(tab, "./layouts/a.json").levels).toEqual([]);
  });

  test("a nested layout's levels arrive outermost first, each naming itself", async () => {
    installMockPlatform(
      {},
      {
        "layouts/base.json": JSON.stringify({
          $head: [{ attributes: { content: "from base", name: "description" }, tagName: "meta" }],
          tagName: "div",
        }),
        "layouts/blog-post.json": JSON.stringify({
          $head: [{ attributes: { content: "post title", property: "og:title" }, tagName: "meta" }],
          $layout: "./layouts/base.json",
          tagName: "div",
        }),
      },
    );
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
    layoutHeadEntries(tab, "./layouts/blog-post.json");
    await flush();
    const { levels, name } = layoutHeadEntries(tab, "./layouts/blog-post.json");
    expect(name).toBe("Blog Post");
    expect(levels.map((level) => level.name)).toEqual(["Base", "Blog Post"]);
    expect(levels[0]?.entries).toHaveLength(1);
    expect(levels[1]?.entries).toHaveLength(1);
    const preview = seoPreviewFor(tab, { $layout: "./layouts/blog-post.json", tagName: "div" });
    expect(seoField(preview, "description")).toMatchObject({ donor: "Base", source: "layout" });
    expect(warningIds(preview)).not.toContain("description-missing");
  });

  test("a surface that tracked the head runs again when the layout layer lands, with no repaint asked for", async () => {
    const { effect } = await import("../src/reactivity");
    const { trackLayoutHead } = await import("../src/panels/head-panel");
    const tab = seedLayout();
    let runs = 0;
    const runner = effect(() => {
      trackLayoutHead();
      runs += 1;
    });
    layoutHeadEntries(tab);
    await flush();
    runner.effect.stop();
    expect(runs).toBeGreaterThan(1);
    expect(layoutHeadEntries(tab).levels).toHaveLength(1);
  });

  test("and when the picker's layout listing lands", async () => {
    const { effect } = await import("../src/reactivity");
    const { layoutPickerEntries, trackLayoutHead } = await import("../src/panels/head-panel");
    seedLayout();
    invalidateLayoutPickerCache();
    const seen: (number | null)[] = [];
    const runner = effect(() => {
      trackLayoutHead();
      seen.push(layoutPickerEntries()?.length ?? null);
    });
    await flush();
    runner.effect.stop();
    expect(seen[0]).toBeNull();
    expect(seen.at(-1)).toBeGreaterThan(0);
  });

  test("invalidateLayoutPickerCache drops the head too — one event, one answer", async () => {
    const tab = seedLayout();
    layoutHeadEntries(tab);
    await flush();
    expect(layoutHeadEntries(tab).levels).toHaveLength(1);
    invalidateLayoutPickerCache();
    expect(layoutHeadEntries(tab).levels).toEqual([]);
  });

  test("a second layout asked for mid-flight owns the cache; the first is discarded", async () => {
    const tab = seedLayout();
    layoutHeadEntries(tab, "./layouts/main-layout.json");
    layoutHeadEntries(tab, "./layouts/other.json");
    await flush();
    // The superseded read must not have written "Main Layout"'s entries under "Other".
    expect(layoutHeadEntries(tab, "./layouts/other.json").levels).toEqual([]);
  });

  test("layoutDisplayName reads a path the way a person names the layout", () => {
    expect(layoutDisplayName("./layouts/blog_post.json")).toBe("Blog Post");
    expect(layoutDisplayName("layouts/nested/marketing-page.json")).toBe("Nested Marketing Page");
    expect(layoutDisplayName("./layouts/base.jxn")).toBe("Base");
  });

  test("seoPreviewFor reads the open document, its layout, and the project config", async () => {
    installMockPlatform(
      {},
      {
        "layouts/main-layout.json": JSON.stringify({
          $head: [
            { attributes: { content: "layout summary", name: "description" }, tagName: "meta" },
          ],
          tagName: "div",
        }),
      },
    );
    resetStudioState({
      isSiteProject: true,
      projectConfig: {
        $head: [
          { attributes: { content: "/site-card.png", property: "og:image" }, tagName: "meta" },
        ],
        defaults: { layout: "./layouts/main-layout.json" },
        name: "Acme",
        url: "https://acme.test",
      },
    });
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
    seoPreviewFor(tab, { tagName: "div" });
    await flush();

    const preview = seoPreviewFor(tab, { tagName: "div", title: "About" });
    expect(preview.url.href).toBe("https://acme.test/about");
    expect(seoField(preview, "title")).toMatchObject({ source: "page", value: "About" });
    expect(seoField(preview, "description")).toMatchObject({
      donor: "Main Layout",
      source: "layout",
      value: "layout summary",
    });
    expect(seoField(preview, "og:image")).toMatchObject({
      donor: "Site head",
      source: "site",
      value: "/site-card.png",
    });
  });
});

// ─── Counting what a reader sees ─────────────────────────────────────────────

describe("visibleLength", () => {
  test("counts graphemes, not UTF-16 code units", () => {
    /*
     * `String.length` is not a count of anything a person can see: an emoji is 2 code units, a flag
     * is 4, and a multi-person emoji with a zero-width joiner is more. A budget counter reporting
     * those numbers is wrong by exactly that margin.
     */
    expect(visibleLength("hello")).toBe(5);
    expect(visibleLength("🚀")).toBe(1);
    expect("🚀".length).toBe(2);
    expect(visibleLength("🇬🇧")).toBe(1);
    expect(visibleLength("👩‍🚀")).toBe(1);
    expect(visibleLength("café")).toBe(4);
    // A decomposed é is two code points and one grapheme.
    expect(visibleLength("café")).toBe(4);
    expect(visibleLength("")).toBe(0);
  });

  test("the over-limit warning counts the same way the badge does", () => {
    const long = "🚀".repeat(40);
    // 80 code units, 40 graphemes: the old counter called this over a 60-character title budget.
    expect(long.length).toBe(80);
    expect(visibleLength(long)).toBe(40);
  });
});

// ─── The Page tab's groups (§6) ──────────────────────────────────────────────

describe("the Page tab's groups", () => {
  /** The sections a host drew, by key, in order. */
  function sectionKeys(host: HTMLElement): string[] {
    return [...host.querySelectorAll<HTMLElement>('[part="section"]')].map(
      (el) => el.dataset.section ?? "",
    );
  }

  test("a page reads Page, Template, Search & sharing, Advanced, then its custom tags", async () => {
    setupSitePage("pages/about.json");
    await draw({ tagName: "div" });
    await flush();
    const drawn = await draw({ tagName: "div", title: "About" });
    expect(sectionKeys(drawn.host)).toEqual(["page", "layout", "search", "advanced", "custom"]);
    expect(heading(drawn.host, "layout")).toBe("Template");
    expect(heading(drawn.host, "search")).toBe("Search & sharing");
    const advanced = section(drawn.host, "advanced")!;
    expect(
      [...advanced.querySelectorAll<HTMLElement>('[part="row"]')].map((r) => r.dataset.prop),
    ).toEqual(["viewport", "icon", "og:title", "og:description", "og:type", "file"]);
    expect(row(advanced, "og:title").querySelector('[part="row-name"]')?.textContent).toBe(
      "Social title",
    );
    expect(row(advanced, "file").querySelector('[part="readout"]')?.textContent).toBe(
      "pages/about.json",
    );
  });

  test("a document with no file has no File line", async () => {
    resetStudioState({ isSiteProject: false, projectConfig: {} });
    closeAllTabs();
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "advanced")!.querySelector('[data-prop="file"]')).toBeNull();
  });
});

describe("a collection's page in the Page tab", () => {
  const POSTS: JsonObject = {
    format: "Markdown",
    schema: {
      properties: {
        cover: { format: "image", type: "string" },
        flags: { type: "object" },
        order: { type: "integer" },
        published: { format: "date", type: "string" },
        rating: { type: "number" },
        starred: { type: "boolean" },
        tags: { type: "array" },
        title: { title: "Headline", type: "string" },
        updated: { format: "date-time", type: "string" },
      },
      type: "object",
    },
    source: "./content/posts/",
  };

  /** The Post page, under a project whose `posts` collection is `posts`. */
  async function drawPostPage(posts: JsonObject = POSTS) {
    installMockPlatform({ listDirectory: async () => [] });
    resetStudioState({ isSiteProject: true, projectConfig: { content: { posts } } });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/blog/[slug].json" });
    return draw({
      $paths: { contentType: "posts", param: "slug" },
      state: { post: { $prototype: "ContentEntry", contentType: "posts" } },
      tagName: "article",
    });
  }

  test("leads with one page for every entry, its URL pattern, then the fields it can place", async () => {
    const drawn = await drawPostPage();
    expect(section(drawn.host, "page")).toBeNull();
    expect(heading(drawn.host, "collection")).toBe("One page for every entry in Posts");
    const pattern = row(section(drawn.host, "collection")!, "url");
    expect(pattern.querySelector('[part="row-name"]')?.textContent).toBe("URL pattern");
    expect(pattern.querySelector('[part="readout"]')?.textContent).toBe("/blog/:slug");
    const fields = section(drawn.host, "fields")!;
    expect(
      [...fields.querySelectorAll<HTMLElement>('[part="field-chip"]')].map((chip) => [
        chip.dataset.field,
        chip.querySelector('[part="field-name"]')?.textContent,
        chip.querySelector('[part="field-kind"]')?.textContent,
      ]),
    ).toEqual([
      ["cover", "Cover", "image"],
      ["flags", "Flags", "group"],
      ["order", "Order", "number"],
      ["published", "Published", "date"],
      ["rating", "Rating", "number"],
      ["starred", "Starred", "yes/no"],
      ["tags", "Tags", "list"],
      ["title", "Headline", "text"],
      ["updated", "Updated", "date"],
      ["$children", "Body", "rich text"],
    ]);
    expect(fields.querySelector('[part="section-note"]')?.textContent).toContain("Drag a field");
  });

  test("each field drags an element showing it, read by the page's own entry key", async () => {
    await drawPostPage();
    expect(fieldDragData("field:title")).toEqual({
      fragment: { tagName: "p", textContent: "${state.post.data.title}" },
      type: "block",
    });
    expect(fieldDragData("field:cover")?.fragment).toEqual({
      attributes: { alt: "", src: "${state.post.data.cover}" },
      tagName: "img",
    });
    expect(fieldDragData("field:published")?.fragment.tagName).toBe("time");
    expect(fieldDragData("field:$children")?.fragment).toEqual({
      children: "${state.post.$children ?? []}",
      tagName: "div",
    });
    // A copy each time: an inserted element must not share a node with the next drag.
    expect(fieldDragData("field:title")?.fragment).not.toBe(fieldDragData("field:title")?.fragment);
    expect(fieldDragData("field:nope")).toBeNull();
  });

  test("a collection with no body, or no fields and no body, has nothing extra to place", async () => {
    let drawn = await drawPostPage({ ...POSTS, format: "json" });
    expect(section(drawn.host, "fields")!.querySelector('[data-field="$children"]')).toBeNull();
    drawn = await drawPostPage({ format: "csv", source: "./content/posts.csv" });
    expect(section(drawn.host, "fields")).toBeNull();
    drawn = await drawPostPage({ source: "./content/posts/" });
    expect(section(drawn.host, "fields")).toBeNull();
  });

  test("a page whose $paths names no declared collection is an ordinary page", async () => {
    installMockPlatform({ listDirectory: async () => [] });
    resetStudioState({ isSiteProject: true, projectConfig: { content: {} } });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/[slug].json" });
    let drawn = await draw({ $paths: { contentType: "posts" }, tagName: "article" });
    expect(section(drawn.host, "page")).not.toBeNull();
    drawn = await draw({ $paths: [{ slug: "a" }], tagName: "article" });
    expect(section(drawn.host, "collection")).toBeNull();
    // With no ContentEntry, the field rows read the conventional `entry`.
    resetStudioState({ isSiteProject: true, projectConfig: { content: { posts: POSTS } } });
    await draw({ $paths: { contentType: "posts" }, tagName: "article" });
    expect(fieldDragData("field:title")?.fragment.textContent).toBe("${state.entry.data.title}");
  });

  test("the field chips are drag sources, released when the panel draws another document", async () => {
    const drawn = await drawPostPage();
    const chip = drawn.host.querySelector<HTMLElement>('[part="field-chip"]')!;
    expect(chip.getAttribute("draggable")).toBe("true");
    resetStudioState({ isSiteProject: false, projectConfig: {} });
    closeAllTabs();
    await draw({ tagName: "div" });
    expect(drawn.host.isConnected).toBe(true);
  });
});

// ─── Templates, language and search visibility ───────────────────────────────

describe("a page whose template is gone", () => {
  /** Draw, let the listing and any file read land, and draw again. */
  async function settled(doc: JxMutableNode): Promise<HTMLElement> {
    await draw(doc);
    await flush();
    await draw(doc);
    await flush();
    const drawn = await draw(doc);
    return section(drawn.host, "layout")!;
  }

  test("the picker says it is missing and offers no Edit template", async () => {
    setupSitePage();
    for (const path of ["layouts/marketing.json", "layouts/partials/old.json"]) {
      const layout = await settled({ $layout: `./${path}`, tagName: "div" });
      expect(layout.textContent).toContain("(missing)");
      expect(layout.textContent).toContain(`${path} does not exist`);
      expect(layout.textContent).not.toContain("Edit template");
    }
  });

  test("a template the picker does not list, but that is there, is not called missing", async () => {
    setupSitePage("pages/about.json", { "layouts/partials/bare.json": "{}" });
    const layout = await settled({ $layout: "./layouts/partials/bare.json", tagName: "div" });
    expect(layout.textContent).not.toContain("does not exist");
    expect(layout.textContent).toContain("Edit template");
  });
});

describe("a default template that is gone", () => {
  test("is listed as missing under Default", async () => {
    setupSitePage();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { defaults: { layout: "./layouts/gone.json" } },
    });
    await draw({ tagName: "div" });
    await flush();
    await draw({ tagName: "div" });
    await flush();
    const drawn = await draw({ tagName: "div" });
    const layout = section(drawn.host, "layout")!;
    expect(layout.textContent).toContain("(missing)");
    expect(layout.textContent).toContain("layouts/gone.json does not exist");
    expect(layout.textContent).not.toContain("Edit template");
  });

  test("is still marked on a page that uses none", async () => {
    setupSitePage();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { defaults: { layout: "./layouts/gone.json" } },
    });
    const doc = { $layout: false, tagName: "div" } as const;
    await draw({ ...doc });
    await flush();
    await draw({ ...doc });
    await flush();
    const drawn = await draw({ ...doc });
    const layout = section(drawn.host, "layout")!;
    expect(layout.textContent).toContain("(missing)");
    expect(layout.textContent).not.toContain("does not exist");
  });
});

describe("a template that cannot be checked", () => {
  /** The read fails, and `listing` answers for the folders. */
  async function judged(listing: (dir: string) => Promise<DirEntry[]>): Promise<string> {
    installMockPlatform({
      listDirectory: listing,
      readFile: async () => {
        throw new Error("network");
      },
    });
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    resetWorkspaceWithTab(undefined, { documentPath: "pages/about.json" });
    const doc = { $layout: "./layouts/deep/frame.json", tagName: "div" };
    await draw(doc);
    await flush(8);
    await draw(doc);
    await flush(8);
    const drawn = await draw(doc);
    return section(drawn.host, "layout")!.textContent;
  }
  const entry = (name: string, path: string, type: DirEntry["type"]): DirEntry => ({
    name,
    path,
    type,
  });

  test("is called missing when a folder lacks the next step of its path", async () => {
    const text = await judged(async () => []);
    expect(text).toContain("does not exist");
  });

  test("is not called missing when a folder cannot be listed", async () => {
    const text = await judged(async () => {
      throw new Error("offline");
    });
    expect(text).not.toContain("does not exist");
  });

  test("is not called missing when every step of its path is there", async () => {
    const text = await judged(async (dir) => {
      if (dir === ".") {
        return [entry("layouts", "layouts", "directory")];
      }
      if (dir === "layouts") {
        return [entry("deep", "layouts/deep", "directory")];
      }
      return [entry("frame.json", "layouts/deep/frame.json", "file")];
    });
    expect(text).not.toContain("does not exist");
  });
});

describe("a template open on its own", () => {
  test("has no Title or Language to set", async () => {
    setupSitePage("layouts/frame.json");
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "page")).toBeNull();
  });
});

describe("language", () => {
  test("writes $lang, shows the site's default, and clears it", async () => {
    setupSitePage();
    const drawn = await draw({ tagName: "div" });
    const page = section(drawn.host, "page")!;
    expect(control(page, "lang").getAttribute("placeholder")).toBe("en");
    setAndFire(page, "lang", "fr-CA");
    expect(drawn.doc.$lang).toBe("fr-CA");
    setAndFire(page, "lang", "");
    expect(drawn.doc.$lang).toBeUndefined();
  });

  test("refuses a tag the build cannot read", async () => {
    setupSitePage();
    const drawn = await draw({ tagName: "div" });
    setAndFire(section(drawn.host, "page")!, "lang", "en_US");
    expect(drawn.doc.$lang).toBeUndefined();
  });

  test("is not offered where each address has its own language", async () => {
    setupSitePage();
    resetStudioState({
      isSiteProject: true,
      projectConfig: { i18n: { locales: ["en", "fr"] } },
    });
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "page")!.querySelector('[data-prop="lang"]')).toBeNull();
  });

  test("a page that already names a language keeps the field on a site with locales", async () => {
    setupSitePage();
    resetStudioState({ isSiteProject: true, projectConfig: { i18n: { locales: ["en", "fr"] } } });
    const drawn = await draw({ $lang: "de", tagName: "div" });
    expect(control(section(drawn.host, "page")!, "lang").value).toBe("de");
  });

  test("its dot removes the language", async () => {
    setupSitePage();
    const drawn = await draw({ $lang: "fr", tagName: "div" });
    clearRow(section(drawn.host, "page")!, "lang");
    expect(drawn.doc.$lang).toBeUndefined();
  });

  test("an edit elsewhere on a Markdown page keeps its language", () => {
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { $lang: "fr", title: "About" };
    applyContentMutation(
      tab,
      () => {},
      (d) => {
        d.title = "Us";
      },
    );
    expect(tab.doc.content.frontmatter).toEqual({ $lang: "fr", title: "Us" });
  });

  test("on a Markdown page it is a frontmatter key", () => {
    const tab = resetWorkspaceWithTab(undefined, { documentPath: "pages/about.md" });
    tab.doc.mode = "content";
    tab.doc.content.frontmatter = { title: "About" };
    applyContentMutation(
      tab,
      () => {},
      (d) => {
        d.$lang = "fr";
      },
    );
    expect(tab.doc.content.frontmatter).toEqual({ $lang: "fr", title: "About" });
    expect(buildHeadDoc(tab.doc.document, tab.doc.content.frontmatter).$lang).toBe("fr");
  });
});

describe("hide from search engines", () => {
  /** The native box inside the switch's `jx-checkbox`. */
  const box = (host: HTMLElement) =>
    widget(section(host, "search")!, "noindex").querySelector("input")!;
  const tick = (el: HTMLInputElement, next: boolean) => {
    el.checked = next;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  test("ticking writes robots noindex, unticking removes it", async () => {
    setupSitePage();
    const drawn = await draw({ tagName: "div" });
    expect(box(drawn.host).checked).toBe(false);
    tick(box(drawn.host), true);
    expect(metaContent(drawn.doc, "name", "robots")).toBe("noindex");

    const again = await draw(drawn.doc);
    expect(box(again.host).checked).toBe(true);
    tick(box(again.host), false);
    expect(metaContent(again.doc, "name", "robots")).toBeUndefined();
  });

  test("says when the template or site already hides the page", async () => {
    setupSitePage();
    resetStudioState({
      isSiteProject: true,
      projectConfig: {
        $head: [{ attributes: { content: "noindex", name: "robots" }, tagName: "meta" }],
      },
    });
    const drawn = await draw({ tagName: "div" });
    expect(section(drawn.host, "search")!.textContent).toContain("already hides this page");
  });

  test("two robots tags become one, and unticking clears both", async () => {
    setupSitePage();
    const robots = (content: string) => ({
      attributes: { content, name: "robots" },
      tagName: "meta",
    });
    const $head = [robots("nofollow"), robots("noindex, follow")];
    const drawn = await draw({ $head, tagName: "div" });
    expect(box(drawn.host).checked).toBe(true);
    tick(box(drawn.host), false);
    expect(drawn.doc.$head).toEqual([robots("follow")]);
  });

  test("taking the switch off `none` keeps links unfollowed", async () => {
    setupSitePage();
    const none = { attributes: { content: "none", name: "robots" }, tagName: "meta" };
    const drawn = await draw({ $head: [none], tagName: "div" });
    tick(box(drawn.host), false);
    expect(drawn.doc.$head).toEqual([
      { ...none, attributes: { content: "nofollow", name: "robots" } },
    ]);
  });

  test("an empty slot in a head does not break the panel", async () => {
    setupSitePage();
    /* SAFETY: a hand-written `$head` can hold an empty slot the type does not allow for. */
    const empty = [null] as never;
    resetStudioState({ isSiteProject: true, projectConfig: { $head: empty } });
    const drawn = await draw({ $head: empty, tagName: "div" });
    expect(box(drawn.host).checked).toBe(false);
  });

  test("a page's own robots tag replaces the site's, so no note claims it is hidden", async () => {
    setupSitePage();
    const robots = (content: string) => ({
      attributes: { content, name: "robots" },
      tagName: "meta",
    });
    resetStudioState({ isSiteProject: true, projectConfig: { $head: [robots("noindex")] } });
    const drawn = await draw({ $head: [robots("nofollow")], tagName: "div" });
    expect(section(drawn.host, "search")!.textContent).not.toContain("already hides this page");
  });

  test("other robots directives survive", async () => {
    setupSitePage();
    const drawn = await draw({
      $head: [{ attributes: { content: "nofollow", name: "robots" }, tagName: "meta" }],
      tagName: "div",
    });
    tick(box(drawn.host), true);
    expect(metaContent(drawn.doc, "name", "robots")).toBe("noindex, nofollow");
  });
});
