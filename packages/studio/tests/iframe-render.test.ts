import "./with-dom.js";
import { afterEach, describe, expect, test } from "bun:test";
import {
  defineElement,
  preloadModule,
  setCanvasDelinkAnchors,
  setCanvasLightComponents,
  setCanvasViewportTranspose,
  setStampPropBindings,
} from "@jxsuite/runtime";
import {
  applyCanvasDialogOpen,
  applyCanvasPopoverOpen,
  applyBindingDisplay,
  applyPreviewColorScheme,
  applyPreviewLocale,
  captureLocaleBaseline,
  applySiteStyle,
  CANVAS_OVERLAY_CSS,
  CANVAS_OVERLAY_STYLE_ID,
  EDIT_PLACEHOLDER_CSS,
  EDIT_PLACEHOLDER_STYLE_ID,
  EMPTY_SLOT_SELECTOR,
  injectHead,
  installCanvasImageRetry,
  makeStamper,
  MISSING_COMPONENT_STYLE_ID,
  prepareResolvedDocument,
  registerElements,
  STYLEBOOK_STYLE_ID,
  syncCanvasOverlayCss,
  syncEditableRoot,
  syncEditModeCss,
  syncStylebookCss,
} from "../src/canvas/iframe-render";
import { BUILD_LANES } from "@jxsuite/schema/asset-paths";
import { KIT_LOADERS } from "@jxsuite/ui/loaders";
import { CANVAS_MODES } from "../src/canvas/iframe-protocol";
import { SITE_STYLE_ID } from "@jxsuite/site/site-style";
import type { AssetContext } from "../src/canvas/asset-refs";
import type { JxDocument } from "@jxsuite/schema/types";
import type { PathMapCtx } from "../src/canvas/path-mapping";
import type { RenderDocumentOptions, RenderHandle } from "../src/canvas/iframe-render";
import { serializeJxPath } from "../src/canvas/path-mapping";
import { renderSubtreeIframe } from "../src/canvas/iframe-subtree";

/** Both halves of a full render in one call, for a container nothing must be released from. */
async function renderResolvedDocument(opts: RenderDocumentOptions): Promise<RenderHandle> {
  const commit = await prepareResolvedDocument(opts);
  return commit();
}

/** The first element `root` holds for `selector`; a render that drew none fails the test here. */
function rendered(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`nothing rendered for ${selector}`);
  }
  return el;
}

/** The element a render put first in `container`. */
function firstElementOf(container: HTMLElement): HTMLElement {
  const el = container.firstElementChild;
  if (!(el instanceof HTMLElement)) {
    throw new TypeError("the render left the container empty");
  }
  return el;
}

/** The text of the stylesheet a sync installed under `id`, read back out of the document head. */
function installedSheet(id: string): string {
  const text = document.head.querySelector(`#${id}`)?.textContent;
  if (!text) {
    throw new Error(`no stylesheet #${id} is installed`);
  }
  return text;
}

/** The sheet an edit-mode render installs, removed again once read. */
function editModeSheet(): string {
  syncEditModeCss(document, "edit");
  const css = installedSheet(EDIT_PLACEHOLDER_STYLE_ID);
  syncEditModeCss(document, "stylebook");
  return css;
}

/** The overlay sheet every render installs, removed again once read. */
function overlaySheet(): string {
  syncCanvasOverlayCss(document);
  const css = installedSheet(CANVAS_OVERLAY_STYLE_ID);
  document.head.querySelector(`#${CANVAS_OVERLAY_STYLE_ID}`)?.remove();
  return css;
}

const ctx: PathMapCtx = {
  canvasMode: "design",
  layoutWrapped: false,
  pageContentOffset: null,
  pageContentPrefix: null,
};

describe("syncEditableRoot accessibility", () => {
  test("the editable region announces as a multiline textbox, and drops it when not editable", () => {
    const container = document.createElement("div");
    syncEditableRoot(container, "edit");
    // A bare contenteditable div announces as an unlabelled group; the one surface an author types
    // Into was the least described thing in the editor.
    expect(container.getAttribute("role")).toBe("textbox");
    expect(container.getAttribute("aria-multiline")).toBe("true");
    expect(container.getAttribute("aria-label")).toBeTruthy();
    expect(container.getAttribute("contenteditable")).toBe("true");

    syncEditableRoot(container, "stylebook");
    expect(container.getAttribute("role")).toBeNull();
    expect(container.getAttribute("aria-multiline")).toBeNull();
    expect(container.getAttribute("aria-label")).toBeNull();
    expect(container.getAttribute("contenteditable")).toBeNull();
  });
});

describe("syncEditableRoot roles", () => {
  test("no block gains a role the author did not write", async () => {
    const container = document.createElement("div");
    const doc: JxDocument = {
      children: [
        { children: ["a"], tagName: "p" },
        { children: ["b"], tagName: "h2" },
        { attributes: { role: "navigation" }, children: [{ tagName: "span" }], tagName: "section" },
      ],
      tagName: "div",
    };
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "edit",
    });
    syncEditableRoot(container, "edit");
    const roled = [...container.querySelectorAll("[role]")];
    expect(container.getAttribute("role")).toBe("textbox");
    expect(roled).toHaveLength(1);
    expect(roled[0]!.tagName.toLowerCase()).toBe("section");
    handle.dispose();
  });
});

describe("renderResolvedDocument", () => {
  test("a Stylebook specimen's source-less image is a placeholder; a page's is left empty", async () => {
    const doc: JxDocument = {
      children: [{ attributes: { src: "" }, tagName: "img" }],
      tagName: "div",
    };
    const srcIn = async (mode: "stylebook" | "design") => {
      const container = document.createElement("div");
      const handle = await renderResolvedDocument({
        container,
        doc,
        docBase: "http://localhost:3000/page.json",
        mapperCtx: ctx,
        mode,
      });
      const src = container.querySelector("img")?.getAttribute("src");
      handle.dispose();
      return src;
    };
    expect(await srcIn("stylebook")).toStartWith("data:image/svg+xml,");
    expect(await srcIn("design")).toBe("");
  });

  test("renders a resolved doc into the container and stamps data-jx-path", async () => {
    const container = document.createElement("div");
    const doc: JxDocument = {
      children: [
        { children: ["hi"], tagName: "p" },
        { attributes: { src: "/images/x.jpg" }, tagName: "img" },
      ],
      tagName: "div",
    };
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });

    const root = firstElementOf(container);
    expect(root.tagName).toBe("DIV");
    expect(root.dataset.jxPath).toBe("[]");

    const p = rendered(root, "p");
    expect(p.textContent).toBe("hi");
    expect(p.dataset.jxPath).toBe('["children",0]');

    const img = rendered(root, "img");
    // The asset src is left verbatim — it resolves natively against the iframe's real origin
    // (no data: URL rewriting), which is the bug this migration fixes.
    expect(img.getAttribute("src")).toBe("/images/x.jpg");
    expect(img.dataset.jxPath).toBe('["children",1]');

    handle.dispose();
  });

  test("a typed function body waits for the eraser, then renders", async () => {
    const { eraseBody } = await import("@jxsuite/erase/browser");
    const { setBodyEraser, setBodyEraserLoader } = await import("@jxsuite/runtime");
    let loads = 0;
    setBodyEraserLoader(() => {
      loads += 1;
      return Promise.resolve({ eraseBody });
    });
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      container,
      doc: {
        state: { n: { $prototype: "Function", body: "return (2 as number) + 1;" } },
        tagName: "p",
        textContent: "${state.n}",
      },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    expect(loads).toBe(1);
    expect(firstElementOf(container).textContent).toBe("3");
    handle.dispose();
    setBodyEraser(null);
    setBodyEraserLoader(null);
  });

  test("replaces previous content on re-render", async () => {
    const container = document.createElement("div");
    await renderResolvedDocument({
      container,
      doc: { children: ["one"], tagName: "section" },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    expect(container.querySelector("section")?.textContent).toBe("one");

    await renderResolvedDocument({
      container,
      doc: { children: ["two"], tagName: "article" },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    expect(container.querySelector("section")).toBeNull();
    expect(container.querySelector("article")?.textContent).toBe("two");
  });

  test("a handler updates what the document binds", async () => {
    // Studio gives every render document a `$head`. The runtime reads a node's `$` key as a local
    // Binding, which puts the whole tree in a child scope, and a write from there used to shadow the
    // State instead of changing it: the counter in the first tutorial never counted.
    const container = document.createElement("div");
    const doc: JxDocument = {
      $head: [],
      children: [
        {
          onclick: {
            $expression: { operator: "+=", target: { $ref: "#/state/count" }, value: 1 },
          },
          tagName: "button",
        },
        { tagName: "p", textContent: "${state.count}" },
      ],
      state: { count: { default: 3, type: "integer" } },
      tagName: "counter-card",
    };
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/components/counter-card.json",
      mapperCtx: ctx,
      mode: "design",
    });
    rendered(container, "button").click();
    expect(rendered(container, "p").textContent).toBe("4");
    handle.dispose();
  });

  test("dispose() actually stops the render's reactive effects", async () => {
    // The runtime's renderNode creates its effects with the RUNTIME's copy of @vue/reactivity, and
    // Scope collection is per module instance — a studio-instance effectScope wrap around renderNode
    // Collects NOTHING, so dispose() would silently leak every binding effect of the superseded
    // Render (they keep re-running against detached DOM and pin it in memory).
    const container = document.createElement("div");
    const doc: JxDocument = {
      children: [{ children: ["${state.msg}"], tagName: "p" }],
      state: { msg: "one" },
      tagName: "div",
    };
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    const p = rendered(container, "p");
    expect(p.textContent).toBe("one");

    // Sanity: the binding is live before dispose (the effect tracks the reactive $defs).
    const { defs } = handle.ctx;
    defs.msg = "two";
    expect(p.textContent).toBe("two");

    // After dispose the effect must be dead: further state changes leave the DOM untouched.
    handle.dispose();
    defs.msg = "three";
    expect(p.textContent).toBe("two");
  });
});

/*
 * A full render in two halves (§4.1). The first takes time and must leave the picture already on
 * screen alone, container and head-level sheets both; the second is the swap. A frame replacing a
 * render releases the old one between them, which is only safe if the first half drew nothing.
 */
describe("prepareResolvedDocument", () => {
  const OLD_SITE = "rgb(1, 1, 1)";
  const NEW_SITE = "rgb(2, 2, 2)";

  /** A container showing a previous picture: its own child, the old site style, no edit sheet. */
  function previousPicture() {
    const container = document.createElement("div");
    const old = document.createElement("section");
    container.append(old);
    applySiteStyle({ color: OLD_SITE });
    syncEditModeCss(document, "stylebook");
    return { container, old, siteCss: installedSheet(SITE_STYLE_ID) };
  }

  const nextRender = (container: HTMLElement) => ({
    container,
    doc: { children: [{ children: ["new"], tagName: "p" }], tagName: "article" },
    docBase: "http://localhost:3000/page.json",
    mapperCtx: ctx,
    mode: "edit" as const,
    siteStyle: { color: NEW_SITE },
  });

  afterEach(() => {
    applySiteStyle(null);
    syncEditModeCss(document, "stylebook");
  });

  test("touches neither the container nor the head-level sheets until its result is called", async () => {
    const { container, old, siteCss } = previousPicture();
    expect(siteCss).toContain(OLD_SITE);

    const commit = await prepareResolvedDocument(nextRender(container));

    expect(container.childNodes).toHaveLength(1);
    expect(container.firstElementChild).toBe(old);
    expect(container.hasAttribute("contenteditable")).toBe(false);
    expect(installedSheet(SITE_STYLE_ID)).toBe(siteCss);
    expect(document.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`)).toBeNull();

    const handle = commit();

    // Read at once, with no await between: the swap is one synchronous step.
    const root = firstElementOf(container);
    expect(root).not.toBe(old);
    expect(root.tagName).toBe("ARTICLE");
    expect(root.dataset.jxPath).toBe("[]");
    expect(old.isConnected).toBe(false);
    expect(container.getAttribute("contenteditable")).toBe("true");
    const swapped = installedSheet(SITE_STYLE_ID);
    expect(swapped).toContain(NEW_SITE);
    expect(swapped).not.toContain(OLD_SITE);
    expect(document.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`)).not.toBeNull();
    expect(handle.ctx.mode).toBe("edit");
    handle.dispose();
  });

  test("the two halves in one call draw and swap", async () => {
    const { container, old } = previousPicture();

    const handle = await renderResolvedDocument(nextRender(container));

    const root = firstElementOf(container);
    expect(root).not.toBe(old);
    expect(rendered(container, "p").textContent).toBe("new");
    expect(installedSheet(SITE_STYLE_ID)).toContain(NEW_SITE);
    expect(document.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`)).not.toBeNull();
    handle.dispose();
  });
});

describe("component registration ordering (props applied)", () => {
  // The runtime only applies a custom element's `$props` when the element is ALREADY defined
  // (renderNode gates renderCustomElementWithProps on a truthy customElements.get). So the doc's
  // `$elements` MUST be registered BEFORE renderNode. With the old fire-and-forget ordering the
  // Component upgraded in place to its empty default and the prop was dropped. These tests prove the
  // Fix by observing that the prop reached the DOM.
  let uid = 0;
  const uniqueTag = () => `eer-order-${(uid += 1)}`;

  test("a $props-fed custom element renders WITH its prop applied (registered before renderNode)", async () => {
    const tag = uniqueTag();
    // Component whose child <img> src is driven purely by a state value fed via $props. The default
    // Is "" — the exact empty-render regression symptom — so a real src proves the prop was applied.
    const doc: JxDocument = {
      $elements: [
        {
          children: [{ attributes: { class: "thumb", src: "${state.imgSrc}" }, tagName: "img" }],
          state: { imgSrc: "" },
          tagName: tag,
        },
      ],
      children: [{ $props: { imgSrc: "/images/real.jpg" }, tagName: tag }],
      tagName: "div",
    };

    const container = document.createElement("div");
    // Attach the container so the custom element's async connectedCallback fires on replaceChildren.
    document.body.append(container);
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    // The async connectedCallback renders the component's light DOM on a later microtask/timer.
    await new Promise((r) => {
      setTimeout(r, 150);
    });

    const host = rendered(container, tag);
    expect(host).not.toBeNull();
    const img = rendered(host, "img.thumb");
    expect(img).not.toBeNull();
    // The prop reached the component's state and drove the child src — NOT the empty "" default.
    expect(img.getAttribute("src")).toBe("/images/real.jpg");

    handle.dispose();
    container.remove();
  });

  test("a component drawn in the frame calls the project's formulas, until a render sends none (spec.md §13.4)", async () => {
    const tag = uniqueTag();
    const doc: JxDocument = {
      $elements: [
        {
          children: [{ tagName: "output", textContent: "${typeof state.double}:${state.n}" }],
          state: { n: 4 },
          tagName: tag,
        },
      ],
      children: [{ tagName: tag }],
      tagName: "div",
    };
    const double = {
      $expression: { operator: "*", target: { $ref: "$args/n" }, value: 2 },
      parameters: ["n"],
    };
    const draw = async (projectFormulas?: RenderDocumentOptions["projectFormulas"]) => {
      const container = document.createElement("div");
      document.body.append(container);
      const options: RenderDocumentOptions = {
        container,
        doc,
        docBase: "http://localhost:3000/page.json",
        mapperCtx: ctx,
        mode: "design",
      };
      if (projectFormulas) {
        options.projectFormulas = projectFormulas;
      }
      const handle = await renderResolvedDocument(options);
      await new Promise((r) => {
        setTimeout(r, 150);
      });
      const text = rendered(container, "output").textContent;
      handle.dispose();
      container.remove();
      return text;
    };

    expect(await draw({ double })).toBe("function:4");
    // The next render names no formulas, and the frame's runtime is cleared of the last one's.
    expect(await draw()).toBe("undefined:4");
  });

  test("registerElements resolves before renderNode produces the element", async () => {
    const tag = uniqueTag();
    // A component that has no template but records whether its tag was defined at render time. We
    // Prove ordering directly: renderResolvedDocument must have registered the tag by the time it
    // Returns (which only happens if registration is awaited before renderNode), so the custom
    // Element is defined and its host node — not an inert unknown element — is in the container.
    const doc: JxDocument = {
      $elements: [{ children: [{ tagName: "span" }], state: {}, tagName: tag }],
      children: [{ tagName: tag }],
      tagName: "div",
    };
    // Not yet defined before the render call.
    expect(customElements.get(tag)).toBeUndefined();

    const container = document.createElement("div");
    document.body.append(container);
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });

    // Awaiting the render means registration already completed — the tag is now defined.
    expect(customElements.get(tag)).toBeDefined();
    expect(container.querySelector(tag)).not.toBeNull();

    handle.dispose();
    container.remove();
  });
});

describe("canvas transpose + anchor de-link flags", () => {
  // CRITICAL: `setCanvasViewportTranspose` / `setCanvasDelinkAnchors` are GLOBAL module-level runtime
  // Flags. Reset BOTH to false after every test so they cannot leak into other studio tests.
  afterEach(() => {
    setCanvasViewportTranspose(false);
    setCanvasDelinkAnchors(false);
    document.documentElement.removeAttribute("style");
    document.body.removeAttribute("style");
  });

  test("applySiteStyle transposes viewport units to container units", () => {
    setCanvasViewportTranspose(true);
    applySiteStyle({ "--hero-h": "50vw", minHeight: "100vh" });
    const css = document.head.querySelector("#jx-site-style")!.textContent!;
    // Plain property goes in the body rule, with vh → cqh.
    expect(css).toContain("body { min-height: 100cqh }");
    // `--`-prefixed var goes in the :root rule, with vw → cqw.
    expect(css).toContain(":root { --hero-h: 50cqw }");
  });

  test("applySiteStyle leaves viewport units untouched when the flag is off", () => {
    // Flag defaults to false here (reset in afterEach); no transpose should happen.
    applySiteStyle({ minHeight: "100vh" });
    const css = document.head.querySelector("#jx-site-style")!.textContent!;
    expect(css).toContain("body { min-height: 100vh }");
  });

  test("renderResolvedDocument de-links <a href> in edit mode", async () => {
    const anchorDoc: JxDocument = {
      children: [{ attributes: { href: "/x" }, children: ["go"], tagName: "a" }],
      tagName: "div",
    };

    const editContainer = document.createElement("div");
    const editHandle = await renderResolvedDocument({
      container: editContainer,
      doc: anchorDoc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "edit",
    });
    const editAnchor = rendered(editContainer, "a");
    // Design/edit: the target is stamped on `data-jx-href`, leaving the anchor inert (no real href).
    expect(editAnchor.getAttribute("href")).toBeNull();
    expect(editAnchor.dataset.jxHref).toBe("/x");
    editHandle.dispose();
  });

  test("Project Styles keeps its link specimen a real link, so link styles can match it", async () => {
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      container,
      doc: {
        children: [{ attributes: { href: "#" }, children: ["Visit"], tagName: "a" }],
        tagName: "div",
      },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "stylebook",
    });
    const anchor = rendered(container, "a");
    expect(anchor.getAttribute("href")).toBe("#");
    expect(anchor.dataset.jxHref).toBeUndefined();
    handle.dispose();
  });
});

describe("prop-binding markers (inline prop editing)", () => {
  // `setStampPropBindings` is a GLOBAL module-level runtime flag (same discipline as the transpose/
  // De-link flags above): reset after every test so it cannot leak into other studio tests.
  afterEach(() => {
    setStampPropBindings(false);
  });

  let uid = 0;
  const uniqueTag = () => `eer-propmark-${(uid += 1)}`;

  const instanceDoc = (tag: string): JxDocument => ({
    $elements: [
      {
        children: [{ tagName: "h3", textContent: "${state.title}" }],
        state: { title: "" },
        tagName: tag,
      },
    ],
    children: [{ $props: { title: "Local" }, tagName: tag }],
    tagName: "div",
  });

  test("the edit-mode canvas CSS carries the prop-bound hover/empty affordances", () => {
    const css = editModeSheet();
    expect(css).toContain("[data-jx-bound-prop]:hover");
    expect(css).toContain("[data-jx-bound-prop]:empty");
  });

  test("a design-mode render stamps component internals with data-jx-bound-prop", async () => {
    const tag = uniqueTag();
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await renderResolvedDocument({
      container,
      doc: instanceDoc(tag),
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    // The custom element's async connectedCallback renders its light DOM on a later timer.
    await new Promise((r) => {
      setTimeout(r, 150);
    });

    const h3 = rendered(container, `${tag} h3`);
    expect(h3).not.toBeNull();
    expect(h3.dataset.jxBoundProp).toBe("title");
    expect(h3.textContent).toBe("Local");
    // Internals stay path-less — the marker is the ONLY studio annotation inside the instance.
    expect(h3.dataset.jxPath).toBeUndefined();

    handle.dispose();
    container.remove();
  });

  test("a git-diff render leaves component internals unstamped", async () => {
    const tag = uniqueTag();
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await renderResolvedDocument({
      container,
      doc: instanceDoc(tag),
      docBase: "http://localhost:3000/page.json",
      mapperCtx: { ...ctx, canvasMode: "git-diff" },
      mode: "git-diff",
    });
    await new Promise((r) => {
      setTimeout(r, 150);
    });

    const h3 = rendered(container, `${tag} h3`);
    expect(h3).not.toBeNull();
    expect(h3.dataset.jxBoundProp).toBeUndefined();

    handle.dispose();
    container.remove();
  });
});

describe("makeStamper", () => {
  test("ignores non-element nodes", () => {
    const stamp = makeStamper(ctx);
    const text = document.createTextNode("x");
    expect(() => stamp(text, ["children", 0], "x")).not.toThrow();
  });

  test("stamps a layout node's ORIGIN (file + path in the layout) and no page path", () => {
    const stamp = makeStamper({ ...ctx, layoutWrapped: true });
    const el = document.createElement("div");
    stamp(el, ["children", 0], {
      $__layout: { file: "layouts/base.json", path: ["children", 0, "children", 1] },
    });
    expect(el.dataset.jxLayoutFile).toBe("layouts/base.json");
    expect(el.dataset.jxLayoutPath).toBe('["children",0,"children",1]');
    expect(el.dataset.jxPath).toBeUndefined();
  });

  test("layout CHROME is marked as a region and frozen so no caret can land in it", () => {
    // The bug this closes: the canvas root is permanently contenteditable, so a click on the site
    // Header put a caret there and every keystroke was then silently rejected downstream.
    const stamp = makeStamper({ ...ctx, canvasMode: "edit", layoutWrapped: true });
    const el = document.createElement("header");
    stamp(el, ["children", 0], { $__layout: { file: "layouts/base.json", path: [] } });
    expect(el.dataset.jxLayoutRegion).toBe("");
    expect(el.getAttribute("contenteditable")).toBe("false");
  });

  test("a layout node that WRAPS the page content is neither dimmed nor frozen", () => {
    const stamp = makeStamper({
      ...ctx,
      canvasMode: "edit",
      layoutWrapped: true,
      pageContentPrefix: ["children", 1, "children"],
    });
    const main = document.createElement("main");
    stamp(main, ["children", 1], { $__layout: { file: "layouts/base.json", path: [] } });
    expect(main.dataset.jxLayoutPath).toBe("[]");
    expect(main.dataset.jxLayoutRegion).toBeUndefined();
    expect(main.getAttribute("contenteditable")).toBeNull();
  });

  test("a git-diff side leaves layout chrome editable-agnostic (nothing is an editing host there)", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "git-diff", layoutWrapped: true });
    const el = document.createElement("footer");
    stamp(el, ["children", 2], { $__layout: { file: "layouts/base.json", path: [] } });
    expect(el.dataset.jxLayoutRegion).toBe("");
    expect(el.getAttribute("contenteditable")).toBeNull();
  });

  test("a legacy boolean marker stamps the region but names no file", () => {
    const stamp = makeStamper({ ...ctx, layoutWrapped: true });
    const el = document.createElement("div");
    stamp(el, ["children", 0], { $__layout: true });
    expect(el.dataset.jxLayoutPath).toBe("[]");
    expect(el.dataset.jxLayoutFile).toBeUndefined();
  });

  test("what an entry draws as children is not addressed as the page's own nodes", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "edit" });
    const body = document.createElement("div");
    stamp(body, ["children", 3], {
      attributes: { "data-jx-bound-field": "body" },
      children: "${state.entry.$children ?? []}",
      tagName: "div",
    });
    const para = document.createElement("p");
    stamp(para, ["children", 3, "children", 0], { tagName: "p" });
    const sibling = document.createElement("p");
    stamp(sibling, ["children", 4], { tagName: "p" });
    expect(body.dataset.jxPath).toBe('["children",3]');
    expect(para.dataset.jxPath).toBeUndefined();
    expect(sibling.dataset.jxPath).toBe('["children",4]');
  });

  test("computed children are never the page's own nodes; a bound block's authored ones are", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "edit" });
    const computed = document.createElement("div");
    stamp(computed, ["children", 0], { children: "${state.list}", tagName: "div" });
    const marked = document.createElement("div");
    stamp(marked, ["children", 1], {
      attributes: { "data-jx-bound-field": "Title" },
      children: [{ tagName: "span" }],
      tagName: "div",
    });
    const inside = document.createElement("span");
    stamp(inside, ["children", 0, "children", 0], { tagName: "span" });
    const insideMarked = document.createElement("span");
    stamp(insideMarked, ["children", 1, "children", 0], { tagName: "span" });
    expect(computed.dataset.jxPath).toBe('["children",0]');
    expect(inside.dataset.jxPath).toBeUndefined();
    expect(insideMarked.dataset.jxPath).toBe('["children",1,"children",0]');
  });

  test("a chip carries its expression, name and kind, and no path; nor does what it holds", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "edit" });
    const chip = document.createElement("data");
    stamp(chip, ["children", 0, "children", 1], {
      $__tag: { kind: "field", label: "Post date", source: "${$map.item.data.date}" },
      attributes: { contenteditable: "false" },
      children: ["${$map.item.data.date}"],
      tagName: "data",
    });
    expect(chip.dataset.jxTag).toBe("${$map.item.data.date}");
    expect(chip.dataset.jxTagLabel).toBe("Post date");
    expect(chip.dataset.jxTagKind).toBe("field");
    expect(chip.dataset.jxPath).toBeUndefined();
    // A node the binding's array value was spliced as: `[…, index of the string, place in it]`.
    const spliced = document.createElement("li");
    stamp(spliced, ["children", 0, "children", 1, "children", 0, 2], { tagName: "li" });
    expect(spliced.dataset.jxPath).toBeUndefined();
  });

  test("the element a templated string member is drawn as is marked, and has no path", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "edit" });
    const run = document.createElement("data");
    stamp(run, ["children", 2], { $__text: true, children: ["a "], tagName: "data" });
    expect(run.dataset.jxText).toBe("");
    expect(run.dataset.jxPath).toBeUndefined();
  });

  test("a $switch case that is another document is unstamped and closed; an inline one is not", () => {
    const stamp = makeStamper({ ...ctx, canvasMode: "edit" });
    const host = document.createElement("div");
    stamp(host, ["children", 0], {
      $switch: { $ref: "#/state/page" },
      cases: { about: { $ref: "./about.json" }, home: { tagName: "section" } },
      tagName: "div",
    });
    const remote = document.createElement("article");
    stamp(remote, ["children", 0, "cases", "about"], { tagName: "article" });
    const remoteChild = document.createElement("p");
    stamp(remoteChild, ["children", 0, "cases", "about", "children", 0], { tagName: "p" });
    const inline = document.createElement("section");
    stamp(inline, ["children", 0, "cases", "home"], { tagName: "section" });
    expect(host.dataset.jxPath).toBe('["children",0]');
    expect(remote.dataset.jxPath).toBeUndefined();
    expect(remote.getAttribute("contenteditable")).toBe("false");
    expect(remoteChild.dataset.jxPath).toBeUndefined();
    expect(remoteChild.getAttribute("contenteditable")).toBeNull();
    expect(inline.dataset.jxPath).toBe('["children",0,"cases","home"]');

    // Outside an editable mode nothing is an editing host, so nothing is closed.
    const diff = makeStamper({ ...ctx, canvasMode: "git-diff" });
    stamp(host, ["children", 0], { tagName: "div" });
    diff(document.createElement("div"), [], {
      $switch: { $ref: "#/state/page" },
      cases: { about: { $ref: "./about.json" } },
      tagName: "div",
    });
    const diffRemote = document.createElement("article");
    diff(diffRemote, ["cases", "about"], { tagName: "article" });
    expect(diffRemote.getAttribute("contenteditable")).toBeNull();
  });

  test("stamps data-jx-path on ordinary nodes", () => {
    const stamp = makeStamper(ctx);
    const el = document.createElement("div");
    stamp(el, ["children", 2], { tagName: "div" });
    expect(el.dataset.jxPath).toBe('["children",2]');
  });

  test("marks a component-definition ROOT with data-jx-definition-root; plain roots and nested custom tags stay unmarked", () => {
    const stamp = makeStamper(ctx);
    // The opened doc IS a component definition — its root must not self-instantiate.
    const defRoot = document.createElement("eer-cta");
    stamp(defRoot, [], { tagName: "eer-cta" });
    expect(defRoot.dataset.jxDefinitionRoot).toBe("");
    expect(defRoot.dataset.jxPath).toBe("[]");
    // A page's plain root gets no marker.
    const pageRoot = document.createElement("div");
    stamp(pageRoot, [], { tagName: "div" });
    expect(pageRoot.dataset.jxDefinitionRoot).toBeUndefined();
    // A NESTED custom element is an instantiation site — it must stay live.
    const nested = document.createElement("eer-step");
    stamp(nested, ["children", 1], { tagName: "eer-step" });
    expect(nested.dataset.jxDefinitionRoot).toBeUndefined();
  });
});

describe("component-definition root vs a registered custom element (cross-tab realm reuse)", () => {
  test("rendering a doc whose root tag is ALREADY registered keeps the stamped editable tree", async () => {
    // A previously-rendered page registered the component in this realm (hosts persist across tab
    // Switches). Without the definition-root guard, the upgrade's connectedCallback wipes the
    // Editor-rendered children and re-renders a live instance with default state — the "component
    // Editor shows an uneditable instance" bug.
    await defineElement({
      children: [{ children: ["Default Heading"], tagName: "h2" }],
      state: { heading: "Default Heading" },
      tagName: "x-defroot-test",
    });

    const container = document.createElement("div");
    document.body.append(container);
    const handle = await renderResolvedDocument({
      container,
      doc: {
        children: [{ children: ["Authored Heading"], tagName: "h2" }],
        state: { heading: "Authored Heading" },
        tagName: "x-defroot-test",
      },
      docBase: "http://localhost:3000/components/x-defroot-test.json",
      mapperCtx: ctx,
      mode: "design",
    });
    // ConnectedCallback initialization is async (buildScope) — give it room to (not) fire.
    await new Promise((r) => {
      setTimeout(r, 100);
    });

    const root = firstElementOf(container);
    expect(root.tagName.toLowerCase()).toBe("x-defroot-test");
    expect(root.dataset.jxDefinitionRoot).toBe("");
    // The editable, path-stamped tree survived (not the instance's unstamped re-render).
    const h2 = rendered(root, "h2");
    expect(h2.textContent).toBe("Authored Heading");
    expect(h2.dataset.jxPath).toBe('["children",0]');

    handle.dispose();
    container.remove();
  });
});

describe("applySiteStyle", () => {
  afterEach(() => {
    document.head.querySelector("#jx-site-style")?.remove();
    delete document.documentElement.dataset.colorScheme;
  });

  test("emits a stylesheet: custom properties on :root, plain properties on body", () => {
    applySiteStyle({ "--brand": "#0f0", color: "red", margin: {} });
    const css = document.head.querySelector("#jx-site-style")!.textContent!;
    expect(css).toContain(":root { --brand: #0f0 }");
    expect(css).toContain("body { color: red }");
    // Nested non-@ object values are page-content styling — not part of the site sheet.
    expect(css).not.toContain("margin");
  });

  test("replaces the sheet in place — stale tokens cannot linger", () => {
    applySiteStyle({ "--brand": "#0f0" });
    applySiteStyle({ "--accent": "#00f" });
    const tags = document.head.querySelectorAll("#jx-site-style");
    expect(tags).toHaveLength(1);
    expect(tags[0]!.textContent).toContain("--accent: #00f");
    expect(tags[0]!.textContent).not.toContain("--brand");
  });

  test("dual-emits scheme blocks and declares color-scheme", () => {
    applySiteStyle(
      { "--bg": "#fff", "@--dark": { "--bg": "#000" } },
      { "--dark": "(prefers-color-scheme: dark)" },
    );
    const css = document.head.querySelector("#jx-site-style")!.textContent!;
    expect(css).toContain(
      "@media (prefers-color-scheme: dark) { :root:where(:not([data-color-scheme])) { --bg: #000 } }",
    );
    expect(css).toContain(':root:where([data-color-scheme="dark"]) { --bg: #000 }');
    expect(css).toContain(":root { color-scheme: light dark }");
  });

  test("removes the sheet for null/non-object", () => {
    applySiteStyle({ "--brand": "#0f0" });
    expect(() => applySiteStyle(null)).not.toThrow();
    expect(document.head.querySelector("#jx-site-style")).toBeNull();
  });
});

describe("applyPreviewLocale", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("lang");
    document.documentElement.removeAttribute("dir");
  });

  test("captureLocaleBaseline reads the root as it booted", () => {
    document.documentElement.setAttribute("lang", "en");
    expect(captureLocaleBaseline(document)).toEqual({ dir: null, lang: "en" });
  });

  test("an RTL language sets both; an LTR one restores the booted dir", () => {
    const baseline = { dir: null, lang: "en" };
    applyPreviewLocale(document, { dir: "rtl", locale: "ar" }, baseline);
    expect(document.documentElement.getAttribute("lang")).toBe("ar");
    expect(document.documentElement.getAttribute("dir")).toBe("rtl");
    applyPreviewLocale(document, { dir: "ltr", locale: "fr" }, baseline);
    expect(document.documentElement.getAttribute("lang")).toBe("fr");
    expect(document.documentElement.hasAttribute("dir")).toBe(false);
  });

  test("null restores the baseline, with values or without", () => {
    applyPreviewLocale(document, null, { dir: "ltr", lang: "en" });
    expect(document.documentElement.getAttribute("lang")).toBe("en");
    expect(document.documentElement.getAttribute("dir")).toBe("ltr");
    applyPreviewLocale(document, null, { dir: null, lang: null });
    expect(document.documentElement.hasAttribute("lang")).toBe(false);
    expect(document.documentElement.hasAttribute("dir")).toBe(false);
  });
});

describe("applyBindingDisplay", () => {
  test("names is one attribute on the root; values, or nothing, takes it off", () => {
    const root = document.documentElement;
    applyBindingDisplay(document, "names");
    expect(root.dataset.jxBindingDisplay).toBe("names");
    applyBindingDisplay(document, "names");
    expect(root.dataset.jxBindingDisplay).toBe("names");
    applyBindingDisplay(document, "values");
    expect(root.dataset.jxBindingDisplay).toBeUndefined();
    applyBindingDisplay(document, "names");
    applyBindingDisplay(document, null);
    expect(root.dataset.jxBindingDisplay).toBeUndefined();
  });

  test("the edit sheet draws a chip by its name in that state, and never at rest", () => {
    /** Every selector of a sheet that mentions `needle`, in order. */
    const selectorsWith = (css: string, needle: string): string[] =>
      css
        .split("}")
        .map((rule) => (rule.split("{")[0] ?? "").trim())
        .filter((selector) => selector.includes(needle));
    const HELD =
      "[data-jx-bound-field]:is(:hover:not(:has([data-jx-bound-field]:hover)), [data-jx-active-block])";
    // No selector is a bare chip or a bare bound block: each names the state that draws it.
    expect(selectorsWith(EDIT_PLACEHOLDER_CSS, "data-jx-tag")).toEqual([
      "data[data-jx-tag]:empty::before",
      "[data-jx-active-block] data[data-jx-tag]:not(:has(> *))",
      "[data-jx-active-block] data[data-jx-tag]:not(:has(> *))::before",
      ':root[data-jx-binding-display="names"] data[data-jx-tag]:not(:has(> *))',
      ':root[data-jx-binding-display="names"] data[data-jx-tag]:not(:has(> *))::before',
      // And the unresolved states (studio.md §4.5), each named by the attribute that carries it.
      "data[data-jx-tag][data-jx-status]",
      'data[data-jx-tag][data-jx-status="failed"]',
      "data[data-jx-tag][data-jx-status]:empty::before",
    ]);
    /* The outline alone: the label is the host's (the hover box's label, the Bound pills), so no
       rule here draws a pseudo-element on a bound block, where it took the place of the author's. */
    expect(selectorsWith(EDIT_PLACEHOLDER_CSS, "data-jx-bound-field")).toEqual([HELD]);
    // A chip that holds nodes takes no box, in every mode the document is prepared for.
    expect(selectorsWith(CANVAS_OVERLAY_CSS, "data-jx-tag")).toEqual([
      "data[data-jx-tag]:has(> *)",
    ]);
  });
});

describe("applyPreviewColorScheme", () => {
  afterEach(() => {
    delete document.documentElement.dataset.colorScheme;
  });

  test("sets and clears the forced-scheme attribute on the root element", () => {
    applyPreviewColorScheme(document, "dark");
    expect(document.documentElement.dataset.colorScheme).toBe("dark");
    applyPreviewColorScheme(document, "light");
    expect(document.documentElement.dataset.colorScheme).toBe("light");
    applyPreviewColorScheme(document, null);
    expect(document.documentElement.dataset.colorScheme).toBeUndefined();
  });
});

describe("injectHead", () => {
  afterEach(() => {
    document.head.innerHTML = "";
  });

  test("injects link/meta, rewrites bare specifiers, skips inline scripts, and de-dupes", () => {
    const doc: JxDocument = {
      $head: [
        { attributes: { href: "/x.css", rel: "stylesheet" }, tagName: "link" },
        { attributes: { content: "bar", name: "foo" }, tagName: "meta" },
        { attributes: {}, tagName: "script", textContent: "alert(1)" },
        { attributes: { href: "pkg/y.css", rel: "stylesheet" }, tagName: "link" },
      ],
    };
    injectHead(doc);
    expect(document.head.querySelector('link[href="/x.css"]')).not.toBeNull();
    expect(document.head.querySelector('meta[name="foo"]')).not.toBeNull();
    expect(document.head.querySelector("script")).toBeNull(); // Inline script skipped.
    // Bare specifier rewritten under /node_modules/.
    expect(document.head.querySelector('link[href="/node_modules/pkg/y.css"]')).not.toBeNull();

    // Re-injecting the same head de-dupes by href/src (no duplicate /x.css link).
    injectHead(doc);
    expect(document.head.querySelectorAll('link[href="/x.css"]')).toHaveLength(1);
  });

  test("is a no-op when there is no $head array", () => {
    expect(() => injectHead({})).not.toThrow();
    expect(document.head.children).toHaveLength(0);
  });
});

describe("registerElements", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("registers $ref/inline components, tolerates failures, and skips non-array $elements", async () => {
    // Reject all fetches so $ref resolution fails fast (exercises the catch path without a hang).
    globalThis.fetch = Object.assign(() => Promise.reject(new Error("no network")), {
      preconnect: realFetch.preconnect,
    });
    const doc: JxDocument = {
      $elements: [
        "nonexistent-pkg-xyz", // String → dynamic import (fails) → caught.
        { $ref: "comp.json" }, //  $ref → defineElement(fetch fails) → caught.
        { tagName: "x-inline-comp" }, // Inline def → defineElement registers it.
      ],
    };
    await registerElements(doc, "http://localhost:3000/page.json");
    expect(customElements.get("x-inline-comp")).toBeDefined();

    // Missing/non-array $elements is a no-op.
    expect(await registerElements({}, "http://localhost:3000/")).toBeUndefined();
  });
});

describe("a component whose file cannot be defined", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    document.head.querySelector(`#${MISSING_COMPONENT_STYLE_ID}`)?.remove();
  });

  test("names the dependency that is gone, not the file that imports it", async () => {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) =>
        String(input).includes("b-card")
          ? Response.json({ $elements: [{ $ref: "a-card.json" }], tagName: "b-card" })
          : new Response("", { status: 404 }),
      { preconnect: realFetch.preconnect },
    );
    await registerElements(
      { $elements: [{ $ref: "components/b-card.json" }] },
      "http://localhost:3000/dep/a.json",
    );
    const css = document.head.querySelector(`#${MISSING_COMPONENT_STYLE_ID}`)?.textContent ?? "";
    expect(css).toContain('content:"Component could not load: b-card (missing a-card)"');
  });

  test("labels a tag that is the tail of one already labelled", async () => {
    globalThis.fetch = Object.assign(async () => new Response("", { status: 404 }), {
      preconnect: realFetch.preconnect,
    });
    await registerElements(
      { $elements: [{ $ref: "xa-tail.json" }, { $ref: "a-tail.json#a-tail" }] },
      "http://localhost:3000/tail/a.json",
    );
    const css = document.head.querySelector(`#${MISSING_COMPONENT_STYLE_ID}`)?.textContent ?? "";
    expect(css).toContain('content:"Missing component: a-tail"');
    expect(css).toContain('content:"Missing component: xa-tail"');
  });

  test("is labelled on the canvas by its file's name, once", async () => {
    globalThis.fetch = Object.assign(() => Promise.reject(new Error("gone")), {
      preconnect: realFetch.preconnect,
    });
    const doc: JxDocument = {
      $elements: [{ $ref: "../components/gone-card.jxn" }, { $ref: "../components/Bad.jxn" }],
    };
    await registerElements(doc, "http://localhost:3000/pages/a.json");
    await registerElements(doc, "http://localhost:3000/pages/a.json");
    const css = document.head.querySelector(`#${MISSING_COMPONENT_STYLE_ID}`)?.textContent ?? "";
    expect(css.split('content:"Component could not load: gone-card"')).toHaveLength(2);
    expect(css).toContain("gone-card:not(:defined)::before");
    expect(css).not.toContain("Bad");
  });
});

describe("a .jxn component the editing server answers as text", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("is read with the parser the canvas installs on every render", async () => {
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      container,
      doc: { tagName: "section" },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    handle.dispose();
    const asked: string[] = [];
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        asked.push(String(input));
        return Promise.resolve(
          new Response('/- kdl-version 2\n\nx-jxn-card "From KDL"\n', {
            headers: { "content-type": "text/plain; charset=utf-8" },
          }),
        );
      },
      { preconnect: realFetch.preconnect },
    );
    await registerElements(
      { $elements: [{ $ref: "components/card.jxn" }] },
      "http://localhost:3000/pages/index.json",
    );
    expect(asked).toEqual(["http://localhost:3000/pages/components/card.jxn"]);
    expect(customElements.get("x-jxn-card")).toBeDefined();
  });
});

describe("a $switch case that is another document", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("is fetched against the document's base, in a full render and in a node drawn again", async () => {
    const asked: string[] = [];
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        asked.push(String(input));
        return Promise.resolve(Response.json({ tagName: "article", textContent: "About" }));
      },
      { preconnect: realFetch.preconnect },
    );
    const container = document.createElement("div");
    document.body.append(container);
    const doc: JxDocument = {
      children: [
        {
          $switch: { $ref: "#/state/page" },
          cases: { about: { $ref: "./views/about.json" } },
          tagName: "div",
        },
      ],
      state: { page: "about" },
      tagName: "main",
    };
    // The frame's own address is not the document's: a case resolved against it names a file of
    // The Studio bundle, which the server answers with a 404 or the application shell.
    const handle = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/project/pages/index.json",
      mapperCtx: ctx,
      mode: "design",
    });
    await Bun.sleep(0);
    expect(asked).toEqual(["http://localhost:3000/project/pages/views/about.json"]);
    expect(container.querySelector("article")?.textContent).toBe("About");

    asked.length = 0;
    const again: JxDocument = {
      ...doc,
      children: [
        {
          $switch: { $ref: "#/state/page" },
          cases: { about: { $ref: "./views/other.json" } },
          tagName: "div",
        },
      ],
    };
    renderSubtreeIframe(again, ["children", 0], handle.ctx);
    await Bun.sleep(0);
    expect(asked).toEqual(["http://localhost:3000/project/pages/views/other.json"]);
    handle.dispose();
    container.remove();
  });
});

describe("a surface specimen's render (studio.md §4.6)", () => {
  /** A surface document, read off disk as the canvas reads it. */
  async function surface(name: string): Promise<JxDocument> {
    /* SAFETY: every `src/surfaces/*.json` is a Jx document the shell mounts through the runtime. */
    return (await Bun.file(
      new URL(`../src/surfaces/${name}.json`, import.meta.url),
    ).json()) as JxDocument;
  }

  /** Draw a surface as the frame does for a render that names its specimen. */
  async function draw(
    name: string,
    variant: string | null,
    container: HTMLElement,
  ): Promise<RenderHandle> {
    // The frame answers the kit's behaviour specifiers from its loaders (`iframe-entry.ts`).
    for (const [specifier, load] of Object.entries(KIT_LOADERS)) {
      preloadModule(specifier, load);
    }
    const handle = await renderResolvedDocument({
      container,
      doc: await surface(name),
      docBase: `http://localhost:3000/src/surfaces/${name}.json`,
      mapperCtx: { ...ctx, canvasMode: "edit" },
      mode: "edit",
      specimen: { name, variant },
    });
    await Bun.sleep(0);
    return handle;
  }

  test("the status bar draws its fields with text, and a variant draws another state", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await draw("statusbar", null, container);
    const items = [...container.querySelectorAll('[part="item"]')];
    expect(items.map((item) => item.textContent)).toEqual(["Jx Studio", "main", "h1"]);
    expect(container.querySelectorAll('[part="field"]').length).toBe(2);
    expect(container.querySelector('[part="zoom"]')).not.toBeNull();
    expect(customElements.get("jx-slider")).toBeDefined();
    // The chrome's tokens are in the site sheet, under no project style at all.
    const sheet = installedSheet(SITE_STYLE_ID);
    expect(sheet).toContain("@layer jx-ui");
    expect(sheet).toContain("--fg:");
    handle.dispose();

    const bare = await draw("statusbar", "no-document", container);
    // The SELECTION list is empty there, so the canvas draws its template row (§4.5) and no item.
    expect(container.querySelectorAll('[part="field"]:not([data-jx-template-row])').length).toBe(1);
    expect(
      [...container.querySelectorAll('[part="item"]')].map((item) => item.textContent),
    ).toEqual(["Jx Studio", "main"]);
    expect(container.querySelector('[part="zoom"]')).toBeNull();
    bare.dispose();
    container.remove();
  });

  test("the menu is an instance of the kit's, drawn open with its rows", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await draw("menu", null, container);
    const root = firstElementOf(container);
    // An instance the kit draws, not a definition being edited.
    expect(root.dataset.jxDefinitionRoot).toBeUndefined();
    expect(root.dataset.jxPath).toBe("[]");
    expect(root.getAttribute("role")).toBe("menu");
    expect(root.dataset.jxPopoverOpen).toBe("");
    const rows = [...container.querySelectorAll("jx-menu-item")];
    expect(rows.length).toBe(8);
    expect(container.textContent).toContain("Duplicate");
    expect(container.textContent).not.toMatch(/\$\{|❪/u);
    // The tab's own open state does not close an overlay the surface IS.
    applyCanvasPopoverOpen(container, null);
    expect(root.dataset.jxPopoverOpen).toBe("");
    handle.dispose();
    container.remove();
  });

  test("the style tab draws its editor case, and a dialog surface its dialog", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await draw("style-panel", null, container);
    expect(container.querySelector('[part="filter"]')).not.toBeNull();
    const labels = [...container.querySelectorAll('[part="row-label"]')].map(
      (label) => label.textContent,
    );
    expect(labels.filter((label) => label.startsWith("Font")).length).toBe(1);
    expect(labels.filter((label) => label.startsWith("Tracking")).length).toBe(1);
    expect(container.querySelectorAll('[part="section"]').length).toBe(2);
    expect(container.querySelector('[part="empty"]')).toBeNull();
    handle.dispose();

    const empty = await draw("style-panel", "empty", container);
    expect(container.querySelector('[part="empty-message"]')?.textContent).toBe(
      "Select an element to style it.",
    );
    empty.dispose();

    const modal = await draw("progress-modal", null, container);
    const dialog = rendered(container, "jx-dialog > dialog");
    expect(dialog.dataset.jxDialogOpen).toBe("");
    expect(dialog.textContent).toContain("Installing dependencies");
    applyCanvasDialogOpen(container, null);
    expect(dialog.dataset.jxDialogOpen).toBe("");
    modal.dispose();
    container.remove();
  });

  test("a render that names no specimen, or one the frame lacks, draws as it always did", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const doc = await surface("menu");
    const base = {
      container,
      doc,
      docBase: "http://localhost:3000/src/surfaces/menu.json",
      mapperCtx: { ...ctx, canvasMode: "edit" },
      mode: "edit" as const,
    };
    const plain = await renderResolvedDocument(base);
    expect(firstElementOf(container).dataset.jxDefinitionRoot).toBe("");
    // The next render is no specimen's, so the chrome's tokens leave the sheet with the last one.
    expect(document.head.querySelector(`#${SITE_STYLE_ID}`)).toBeNull();
    plain.dispose();
    const unknown = await renderResolvedDocument({
      ...base,
      specimen: { name: "no-such-surface", variant: null },
    });
    expect(firstElementOf(container).dataset.jxDefinitionRoot).toBe("");
    unknown.dispose();
    container.remove();
  });

  test("a site-style update during a specimen's render keeps the chrome's tokens under it", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const handle = await draw("panel-data", null, container);
    applySiteStyle({ "--brand": "#0f0" });
    const sheet = installedSheet(SITE_STYLE_ID);
    expect(sheet).toContain("--brand: #0f0");
    expect(sheet).toContain("@layer jx-ui");
    handle.dispose();
    container.remove();
  });
});

describe("installCanvasImageRetry", () => {
  // Happy-dom never loads images, so the broken-image `error` event is driven manually. The retry
  // Schedules the re-fire via setTimeout(150 * attempt); swap setTimeout so the backoff fires
  // Synchronously and we can assert the re-fire happened (or didn't) without real waiting.
  function withCapturedTimers<T>(fn: (runPending: () => void) => T): T {
    const origSet = globalThis.setTimeout;
    const origClear = globalThis.clearTimeout;
    const pending: (() => void)[] = [];
    /* Plain-function stand-ins, installed by descriptor: the retry only hands the returned id back
       to `clearTimeout`, which is stubbed alongside, so neither needs Bun's Timer object. */
    Object.defineProperty(globalThis, "setTimeout", {
      value: (cb: () => void) => {
        pending.push(cb);
        return 0;
      },
    });
    Object.defineProperty(globalThis, "clearTimeout", { value: () => {} });
    try {
      return fn(() => {
        for (const cb of pending.splice(0)) {
          cb();
        }
      });
    } finally {
      globalThis.setTimeout = origSet;
      globalThis.clearTimeout = origClear;
    }
  }

  /** Fire a bubbling-irrelevant `error` Event at `img` so the capture-phase root listener sees it. */
  function fireError(img: HTMLImageElement): void {
    img.dispatchEvent(new Event("error"));
  }

  test("an image that settles broken is marked for the placeholder; a load takes the mark off", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const missing = document.createElement("img");
      missing.setAttribute("src", "/gone.jpg");
      const empty = document.createElement("img");
      empty.setAttribute("src", "");
      root.append(missing, empty);
      const stop = installCanvasImageRetry(root, 1);

      // An empty source is not a request a retry could fix: it is a placeholder at once.
      fireError(empty);
      expect(empty.classList.contains("empty-media-placeholder")).toBe(true);
      // A real source is retried first, and marked only when the retries are spent.
      fireError(missing);
      expect(missing.classList.contains("empty-media-placeholder")).toBe(false);
      runPending();
      fireError(missing);
      expect(missing.classList.contains("empty-media-placeholder")).toBe(true);
      // The binding resolved to a picture that loads: it is a picture again.
      missing.dispatchEvent(new Event("load"));
      expect(missing.classList.contains("empty-media-placeholder")).toBe(false);
      // A load from anything but an image is not the mark's business.
      root.dispatchEvent(new Event("load"));

      stop();
      fireError(empty);
      missing.dispatchEvent(new Event("error"));
      expect(missing.classList.contains("empty-media-placeholder")).toBe(false);
    });
  });

  test("re-fires a failed image's request after the backoff", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const img = document.createElement("img");
      img.src = "http://x/y.jpg";
      root.append(img);
      const stop = installCanvasImageRetry(root);

      // Track that src is cleared then re-set to the original (the re-fire).
      const sets: string[] = [];
      let current = img.src;
      Object.defineProperty(img, "src", {
        configurable: true,
        get: () => current,
        set: (v: string) => {
          current = v;
          sets.push(v);
        },
      });

      fireError(img);
      // Re-fire is deferred until the backoff timer runs.
      expect(sets).toEqual([]);
      runPending();
      // Cleared to "" then re-assigned the original URL.
      expect(sets).toEqual(["", "http://x/y.jpg"]);

      stop();
    });
  });

  test("stops retrying after maxAttempts", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const img = document.createElement("img");
      img.src = "http://x/y.jpg";
      root.append(img);
      const stop = installCanvasImageRetry(root, 2);

      let refires = 0;
      let current = img.src;
      Object.defineProperty(img, "src", {
        configurable: true,
        get: () => current,
        set: (v: string) => {
          current = v;
          // Count each completed re-fire (the re-assignment back to a non-empty URL).
          if (v !== "") {
            refires += 1;
          }
        },
      });

      // Two attempts allowed: error → flush, error → flush each re-fire once.
      fireError(img);
      runPending();
      fireError(img);
      runPending();
      expect(refires).toBe(2);

      // Third error exceeds maxAttempts: nothing is scheduled, so a flush re-fires nothing.
      fireError(img);
      runPending();
      expect(refires).toBe(2);

      stop();
    });
  });

  test("ignores a data:-src image", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const img = document.createElement("img");
      img.src = "data:image/png;base64,AAAA";
      root.append(img);
      const stop = installCanvasImageRetry(root);

      let setCount = 0;
      let current = img.src;
      Object.defineProperty(img, "src", {
        configurable: true,
        get: () => current,
        set: (v: string) => {
          current = v;
          setCount += 1;
        },
      });

      fireError(img);
      runPending();
      // No retry was scheduled, so src was never touched.
      expect(setCount).toBe(0);

      stop();
    });
  });

  test("ignores an empty src, which resolves to the document itself", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const img = document.createElement("img");
      img.setAttribute("src", "");
      root.append(img);
      const stop = installCanvasImageRetry(root);

      let setCount = 0;
      // The property reads as the resolved url, as a browser's does for src="" — never "".
      Object.defineProperty(img, "src", {
        configurable: true,
        get: () => "http://127.0.0.1/packages/studio/canvas.html?token=t",
        set: () => {
          setCount += 1;
        },
      });

      fireError(img);
      runPending();
      expect(setCount).toBe(0);

      stop();
    });
  });

  test("ignores an error from a non-image target", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      // A non-<img> subresource (e.g. <script>/<link>) also fires a non-bubbling `error` in capture.
      const script = document.createElement("script");
      root.append(script);
      const stop = installCanvasImageRetry(root);

      let scheduled = false;
      const origSetTimeout = globalThis.setTimeout;
      Object.defineProperty(globalThis, "setTimeout", {
        value: (cb: () => void) => {
          scheduled = true;
          return origSetTimeout(cb, 0);
        },
      });
      try {
        script.dispatchEvent(new Event("error"));
        runPending();
      } finally {
        globalThis.setTimeout = origSetTimeout;
      }
      // The non-image guard returned early — no retry timer was scheduled.
      expect(scheduled).toBe(false);

      stop();
    });
  });

  test("teardown removes the listener so later errors no longer retry", () => {
    withCapturedTimers((runPending) => {
      const root = document.createElement("div");
      const img = document.createElement("img");
      img.src = "http://x/y.jpg";
      root.append(img);
      const stop = installCanvasImageRetry(root);
      stop();

      let setCount = 0;
      let current = img.src;
      Object.defineProperty(img, "src", {
        configurable: true,
        get: () => current,
        set: (v: string) => {
          current = v;
          setCount += 1;
        },
      });

      fireError(img);
      runPending();
      // Listener was removed, so no re-fire was scheduled.
      expect(setCount).toBe(0);
    });
  });
});

// ─── Design/edit-mode canvas CSS (placeholder affordances) ──────────────────────

describe("syncEditModeCss", () => {
  const sheet = () => document.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`);

  test("injects the placeholder stylesheet for design/edit, idempotently", () => {
    syncEditModeCss(document, "design");
    expect(sheet()).toBeTruthy();
    expect(sheet()!.textContent).toContain("Click here to add text...");
    expect(sheet()!.textContent).toContain("Type / for commands");
    syncEditModeCss(document, "edit");
    expect(document.head.querySelectorAll(`#${EDIT_PLACEHOLDER_STYLE_ID}`)).toHaveLength(1);
  });

  test("a template's empty slot is marked; a filled one and a component's own are not", () => {
    const host = document.createElement("div");
    host.innerHTML =
      '<slot data-jx-path="1"></slot><slot data-jx-path="2"><p></p></slot><slot></slot>';
    expect([...host.children].map((el) => el.matches(EMPTY_SLOT_SELECTOR))).toEqual([
      true,
      false,
      false,
    ]);
    syncEditModeCss(document, "design");
    expect(sheet()!.textContent).toContain('content: "Slot: content goes here"');
    expect(sheet()!.textContent).toContain('content: "Slot " attr(name) ": content goes here"');
  });

  test("the text placeholder is gated on DOM emptiness, and yields to the active block", () => {
    // The affordance may not outlive the state it describes. A class stamped from the DOCUMENT
    // Cannot: the first character typed into an empty block reaches the DOM natively, and the
    // Commit that follows comes back as an echo the patcher must not re-render — so the class is
    // Stale for as long as the caret stays, and "Click here to add text..." used to sit beside the
    // Text just typed. The selector is asserted rather than exercised because happy-dom's `:empty`
    // Ignores text children (a text node leaves it matching), so a `matches()` test here would
    // Assert the harness's bug. The DOM semantics are browser-verified: Chrome 151 reports
    // `::after` content "none" for a placeholder-classed <p> holding text, the slash hint for one
    // That is empty and active, and the placeholder again for the `<p><br></p>` that editing a
    // Block to empty actually leaves behind.
    syncEditModeCss(document, "design");
    const css = sheet()!.textContent!;
    /** The selector of the rule declaring `content: "<text>"`. */
    const selectorOf = (text: string) => {
      const rule = css.split("}").find((r) => r.includes(`content: "${text}"`));
      return rule!.slice(0, rule!.indexOf("{")).trim();
    };
    const placeholder = selectorOf("Click here to add text...");
    const hint = selectorOf("Type / for commands");

    // Emptiness is asked of the DOM, and a lone `<br>` — what a browser leaves when a block is
    // Emptied by editing — counts as empty in both rules.
    for (const selector of [placeholder, hint]) {
      expect(selector).toContain(":is(:empty, :has(> br:only-child))");
    }
    // The block holding the caret advertises the slash menu instead; the emptiness test broke the
    // Specificity tie that used to leave that to source order, so the exclusion is explicit.
    expect(placeholder).toContain(":not([data-jx-active-block])");
  });

  test("a git-diff render removes it", () => {
    syncEditModeCss(document, "design");
    expect(sheet()).toBeTruthy();
    syncEditModeCss(document, "git-diff");
    expect(sheet()).toBeNull();
    // Removing when absent is a no-op.
    syncEditModeCss(document, "git-diff");
    expect(sheet()).toBeNull();
  });

  test("a stylebook render removes it (specimens must not show placeholder affordances)", () => {
    syncEditModeCss(document, "edit");
    expect(sheet()).toBeTruthy();
    syncEditModeCss(document, "stylebook");
    expect(sheet()).toBeNull();
  });
});

// ─── Stylebook chrome CSS ────────────────────────────────────────────────────────

describe("syncStylebookCss", () => {
  const sheet = () => document.head.querySelector(`#${STYLEBOOK_STYLE_ID}`);

  afterEach(() => {
    syncStylebookCss(document, "edit");
  });

  test("injects card/section chrome for stylebook mode, idempotently", () => {
    syncStylebookCss(document, "stylebook");
    expect(sheet()).toBeTruthy();
    expect(sheet()!.textContent).toContain(".element-card");
    expect(sheet()!.textContent).toContain(".sb-section");
    // The parent grid disabled preview hits; the iframe must NOT — clicks select specimens.
    expect(sheet()!.textContent).not.toContain("pointer-events: none");
    // A list specimen keeps the padding its markers are drawn in; every other specimen sits flush.
    expect(sheet()!.textContent).toContain(".element-card-preview > :not(ol, ul, menu) {");
    syncStylebookCss(document, "stylebook");
    expect(document.head.querySelectorAll(`#${STYLEBOOK_STYLE_ID}`)).toHaveLength(1);
  });

  test("any other mode removes it", () => {
    syncStylebookCss(document, "stylebook");
    expect(sheet()).toBeTruthy();
    syncStylebookCss(document, "design");
    expect(sheet()).toBeNull();
    syncStylebookCss(document, "design");
    expect(sheet()).toBeNull();
  });

  test("renderResolvedDocument wires it by mode", async () => {
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      container,
      doc: { children: ["x"], tagName: "div" },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: { ...ctx, canvasMode: "stylebook" },
      mode: "stylebook",
    });
    expect(sheet()).toBeTruthy();
    expect(document.head.querySelector(`#${EDIT_PLACEHOLDER_STYLE_ID}`)).toBeNull();
    handle.dispose();
  });
});

/**
 * Slotted page content stays editable inside a component island.
 *
 * The island (`contenteditable="false"` on a component instance) exists so a caret cannot wander
 * into what a component renders for ITSELF. But a component's children are the author's own
 * document. In jx-markdown,
 *
 *     :::eer-intro
 *     If you need reliable rental equipment fast, request a quote today!
 *     :::
 *
 * That paragraph is page content with its own `data-jx-path`, and inheriting the island's `false`
 * made it uneditable. On a page written this way — most component-using pages — the caret could not
 * be placed ANYWHERE, and the only route to the text was the properties sidebar. Measured in Chrome
 * on a real project: 23 stamped blocks, 0 of them editable.
 */
describe("component islands and the document inside them", () => {
  const editable: PathMapCtx = { ...ctx, canvasMode: "edit" };

  /** Stamp a component instance at `path`, then a child of it, and report the child. */
  function stampChild(
    componentPath: (string | number)[],
    childPath: (string | number)[],
    childTag = "p",
  ): HTMLElement {
    const stamp = makeStamper(editable);
    const host = document.createElement("eer-intro");
    stamp(host, componentPath, { tagName: "eer-intro" });
    const child = document.createElement(childTag);
    stamp(child, childPath, { tagName: childTag });
    return child;
  }

  test("the component instance itself is frozen — it is selected whole, not typed into", () => {
    const stamp = makeStamper(editable);
    const host = document.createElement("eer-intro");
    stamp(host, ["children", 1], { tagName: "eer-intro" });
    expect(host.getAttribute("contenteditable")).toBe("false");
  });

  test("a stamped child of that instance is re-opened", () => {
    const child = stampChild(["children", 1], ["children", 1, "children", 0]);
    expect(child.getAttribute("contenteditable")).toBe("true");
  });

  test("it re-opens at any depth, not just direct children", () => {
    // `:::eer-steps` wrapping `:::eer-step` wrapping a paragraph — three levels, all authored.
    const child = stampChild(["children", 4], ["children", 4, "children", 2, "children", 0]);
    expect(child.getAttribute("contenteditable")).toBe("true");
  });

  test("a SIBLING of the island is left alone — it was never blocked", () => {
    // Path ["children", 2] is not inside ["children", 1]; a prefix test that compared strings
    // Rather than segments would wrongly treat ["children", 10] as inside ["children", 1].
    const child = stampChild(["children", 1], ["children", 2]);
    expect(child.getAttribute("contenteditable")).toBeNull();
  });

  test("a path that merely SHARES A PREFIX DIGIT is not inside the island", () => {
    const child = stampChild(["children", 1], ["children", 10, "children", 0]);
    expect(child.getAttribute("contenteditable")).toBeNull();
  });

  test("top-level page content outside any component is untouched", () => {
    const stamp = makeStamper(editable);
    const el = document.createElement("p");
    stamp(el, ["children", 0], { tagName: "p" });
    // The container is the editing host; a plain block needs no attribute of its own.
    expect(el.getAttribute("contenteditable")).toBeNull();
    expect(el.dataset.jxPath).toBe(serializeJxPath(["children", 0]));
  });

  test("nothing is re-opened in a non-editable mode", () => {
    // Stylebook and git-diff renders have no editing host at all, so an island is never created and
    // There is nothing to re-open. A stray `true` here would make a diff side's text typable.
    const stamp = makeStamper({ ...ctx, canvasMode: "git-diff" });
    const host = document.createElement("eer-intro");
    stamp(host, ["children", 1], { tagName: "eer-intro" });
    const child = document.createElement("p");
    stamp(child, ["children", 1, "children", 0], { tagName: "p" });
    expect(host.getAttribute("contenteditable")).toBeNull();
    expect(child.getAttribute("contenteditable")).toBeNull();
  });

  test("a NESTED component instance stays frozen — it is an island, not slotted prose", () => {
    /* The trap in the re-opening rule, and it is not hypothetical: a nested instance is BOTH an
       island and a stamped descendant of one. Re-opening it unconditionally overrode its own
       freeze, which put a caret directly into a nested component's internals — measured in Chrome,
       16 prop-bound internals became typable that should only be reachable through the nested-host
       activation. `:::eer-categories` wrapping `::eer-category` is the shape. */
    const stamp = makeStamper(editable);
    const outer = document.createElement("eer-categories");
    stamp(outer, ["children", 2], { tagName: "eer-categories" });
    const inner = document.createElement("eer-category");
    stamp(inner, ["children", 2, "children", 0], { tagName: "eer-category" });
    expect(inner.getAttribute("contenteditable")).toBe("false");
  });

  test("but prose slotted into that NESTED instance is still editable", () => {
    // Two components deep, then the author's paragraph. `:::eer-steps` → `:::eer-step` → text.
    const stamp = makeStamper(editable);
    stamp(document.createElement("eer-steps"), ["children", 4], { tagName: "eer-steps" });
    const step = document.createElement("eer-step");
    stamp(step, ["children", 4, "children", 0], { tagName: "eer-step" });
    const prose = document.createElement("p");
    stamp(prose, ["children", 4, "children", 0, "children", 0], { tagName: "p" });
    expect(step.getAttribute("contenteditable")).toBe("false");
    expect(prose.getAttribute("contenteditable")).toBe("true");
  });

  test("the opened document's own root is not an island, so its subtree stays plain", () => {
    // Editing a component DEFINITION: the subtree IS the document. It must not be frozen, and its
    // Children must not be re-opened as though they were escaping one.
    const stamp = makeStamper(editable);
    const root = document.createElement("eer-cta");
    stamp(root, [], { tagName: "eer-cta" });
    const child = document.createElement("p");
    stamp(child, ["children", 0], { tagName: "p" });
    expect(root.getAttribute("contenteditable")).toBeNull();
    expect(child.getAttribute("contenteditable")).toBeNull();
  });
});

/**
 * Asset resolution inside the canvas.
 *
 * The context arrives as PLAIN DATA — the resolver is a function and functions do not cross a realm
 * — and `renderResolvedDocument` is what turns it back into one and installs it on the runtime. It
 * must do so on EVERY render, including to null: the hook is module-global, so a document rendered
 * after a content entry would otherwise resolve its references against that entry's directory.
 */
describe("asset context", () => {
  const REPO: AssetContext = {
    documentDir: "content/posts",
    fileBaseUrl: "https://studio.example.com/p/o/r/main/raw/",
    lanes: BUILD_LANES,
    mounts: [{ dir: "content/posts", urlPrefix: "/content/posts" }],
    space: "repo",
  };

  test("a repo-space context resolves both shapes an author writes", async () => {
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      assets: REPO,
      container,
      doc: {
        children: [
          { attributes: { src: "./images/hero.png" }, tagName: "img" },
          { attributes: { src: "/logo.png" }, tagName: "img" },
        ],
        tagName: "div",
      },
      docBase: "https://studio.example.com/p/o/r/main/raw/content/posts/hello.md",
      mapperCtx: ctx,
      mode: "design",
    });
    const [entryRelative, rooted] = [...container.querySelectorAll("img")];
    expect(entryRelative?.getAttribute("src")).toBe(
      "https://studio.example.com/p/o/r/main/raw/content/posts/images/hero.png",
    );
    // `/logo.png` is the SITE URL of `public/logo.png` — the file the build publishes there.
    expect(rooted?.getAttribute("src")).toBe(
      "https://studio.example.com/p/o/r/main/raw/public/logo.png",
    );
    handle.dispose();
  });

  test("with NO context the reference is left verbatim, and a stale one never leaks", async () => {
    const container = document.createElement("div");
    const doc: JxDocument = {
      children: [{ attributes: { src: "./images/hero.png" }, tagName: "img" }],
      tagName: "div",
    };
    const withCtx = await renderResolvedDocument({
      assets: REPO,
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    withCtx.dispose();
    // The very next render says nothing about assets — so nothing may be resolved.
    const plain = await renderResolvedDocument({
      container,
      doc,
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
    });
    expect(container.querySelector("img")?.getAttribute("src")).toBe("./images/hero.png");
    plain.dispose();
  });

  test("$head resolves a rooted stylesheet and never claims a bare specifier", () => {
    for (const el of document.head.querySelectorAll("link")) {
      el.remove();
    }
    injectHead(
      {
        $head: [
          { attributes: { href: "/styles/main.css", rel: "stylesheet" }, tagName: "link" },
          { attributes: { href: "some-head-pkg/x.css", rel: "stylesheet" }, tagName: "link" },
        ],
      },
      REPO,
    );
    expect(
      document.head.querySelector(
        'link[href="https://studio.example.com/p/o/r/main/raw/public/styles/main.css"]',
      ),
    ).toBeTruthy();
    // `/node_modules/<pkg>` is the HOST's URL space; there is nothing in the repo to resolve it to.
    expect(
      document.head.querySelector('link[href="/node_modules/some-head-pkg/x.css"]'),
    ).toBeTruthy();
  });

  /* The site style block is CSS the canvas emits ITSELF — it never passes through the runtime's
     `applyStyle` — so it needs the resolver installed before it is built, which is why
     `renderResolvedDocument` sets the hook as its very first act. */
  test("a url() in the site style block is resolved too", async () => {
    document.head.querySelector(`#${SITE_STYLE_ID}`)?.remove();
    const handle = await renderResolvedDocument({
      assets: REPO,
      container: document.createElement("div"),
      doc: { tagName: "div" },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: ctx,
      mode: "design",
      siteStyle: { backgroundImage: "url(/bg.png)" },
    });
    expect(document.head.querySelector(`#${SITE_STYLE_ID}`)?.textContent).toContain(
      "url(https://studio.example.com/p/o/r/main/raw/public/bg.png)",
    );
    handle.dispose();
  });
});

describe("applyCanvasDialogOpen", () => {
  /** Two stamped dialogs and a stamped details, as a render would leave them. */
  function twoDialogs() {
    const root = document.createElement("div");
    for (const path of ['["children",0]', '["children",1]']) {
      const el = document.createElement("dialog");
      el.dataset.jxPath = path;
      root.append(el);
    }
    const details = document.createElement("details");
    details.dataset.jxPath = '["children",2]';
    root.append(details);
    document.body.append(root);
    return root;
  }

  test("opens exactly one dialog and closes the rest", () => {
    const root = twoDialogs();
    applyCanvasDialogOpen(root, '["children",1]');
    const open = root.querySelectorAll("[data-jx-dialog-open]");
    expect(open).toHaveLength(1);
    expect(rendered(root, "[data-jx-dialog-open]").dataset.jxPath).toBe('["children",1]');
  });

  test("a path that is not a dialog opens nothing, and null closes them all", () => {
    const root = twoDialogs();
    applyCanvasDialogOpen(root, '["children",2]');
    expect(root.querySelectorAll("[data-jx-dialog-open]")).toHaveLength(0);
    applyCanvasDialogOpen(root, '["children",0]');
    applyCanvasDialogOpen(root, null);
    expect(root.querySelectorAll("[data-jx-dialog-open]")).toHaveLength(0);
  });
});

describe("applyCanvasPopoverOpen", () => {
  /** Two de-popovered panels with stamped paths, as a render would leave them. */
  function twoPanels() {
    const root = document.createElement("div");
    for (const path of ['["children",0]', '["children",1]']) {
      const el = document.createElement("nav");
      el.dataset.jxPopover = "auto";
      el.dataset.jxPath = path;
      root.append(el);
    }
    document.body.append(root);
    return root;
  }

  test("opens exactly one and closes the rest", () => {
    const root = twoPanels();
    applyCanvasPopoverOpen(root, '["children",1]');
    const open = root.querySelectorAll("[data-jx-popover-open]");
    expect(open).toHaveLength(1);
    expect(rendered(root, "[data-jx-popover-open]").dataset.jxPath).toBe('["children",1]');
  });

  test("null closes them all", () => {
    const root = twoPanels();
    applyCanvasPopoverOpen(root, '["children",0]');
    applyCanvasPopoverOpen(root, null);
    expect(root.querySelectorAll("[data-jx-popover-open]")).toHaveLength(0);
  });

  test("it is idempotent, so the host may post the same value freely", () => {
    const root = twoPanels();
    applyCanvasPopoverOpen(root, '["children",0]');
    applyCanvasPopoverOpen(root, '["children",0]');
    expect(root.querySelectorAll("[data-jx-popover-open]")).toHaveLength(1);
  });

  test("a path that is not a popover opens nothing rather than throwing", () => {
    const root = twoPanels();
    const plain = document.createElement("div");
    plain.dataset.jxPath = '["children",2]';
    root.append(plain);
    applyCanvasPopoverOpen(root, '["children",2]');
    expect(root.querySelectorAll("[data-jx-popover-open]")).toHaveLength(0);
  });

  test("a path naming nothing at all is survivable — the host may be ahead of the frame", () => {
    const root = twoPanels();
    expect(() => applyCanvasPopoverOpen(root, '["children",99]')).not.toThrow();
  });
});

describe("CANVAS_OVERLAY_CSS — the canvas UA substitute", () => {
  test("the closed rule is inside a cascade layer, so author styles still beat it", () => {
    const css = overlaySheet();
    expect(css).toContain("@layer jx-canvas-ua {");
    expect(css).toContain("[data-jx-popover]:not([data-jx-popover-open])");
  });

  test("the closed rule is never forced — the canvas must SHOW a base-display defect", () => {
    // A base `display` on a popover defeats the real UA rule on the shipped page too, so forcing
    // The canvas rule would hide a live defect. `@jxsuite/schema/overlays` reports it as
    // `base-display` and the author fixes the document.
    const css = overlaySheet();
    const layer = css.slice(
      css.indexOf("@layer jx-canvas-ua"),
      css.indexOf("[data-jx-popover][data-jx-popover-open]"),
    );
    expect(layer).not.toContain("!important");
    expect(layer).toContain("display: none");
  });

  test("a de-linked anchor keeps the link look, inside the layer an author style beats", () => {
    const css = overlaySheet();
    const layer = css.slice(
      css.indexOf("@layer jx-canvas-ua"),
      css.indexOf("[data-jx-popover][data-jx-popover-open]"),
    );
    expect(layer).toMatch(/a\[data-jx-href\] \{\s*color: LinkText;\s*text-decoration: underline;/);
  });

  test("the editing host takes no wrapping of its own, so long words overflow as they will", () => {
    const css = overlaySheet();
    const layer = css.slice(
      css.indexOf("@layer jx-canvas-ua"),
      css.indexOf("[data-jx-popover][data-jx-popover-open]"),
    );
    expect(layer).toMatch(
      /\[contenteditable\]:not\(\[contenteditable="false"\]\) \{\s*overflow-wrap: inherit;\s*line-break: inherit;/,
    );
  });

  test("an open panel is pinned out of its parent's flex alignment", () => {
    // Measured, not reasoned: every drawer in the fleet sits in its header's flex row, and
    // `align-items: center` centred a 904px panel on a 64px header — half of it above the artboard
    // At a negative offset, contributing nothing to the overflow the host measures.
    const css = overlaySheet();
    expect(css).toContain("align-self: start !important");
    expect(css).toContain("flex: none !important");
  });

  test("`position` IS forced, because shown-in-place is the editing model", () => {
    // A panel that sets `position: fixed` itself would be laid out against the frame's viewport,
    // Which in a de-linked mode is the document's full height. A browser renders it natively.
    const css = overlaySheet();
    expect(css).toContain("position: relative !important");
    // The position rules are the OTHER half and live outside the layer, where an author rule
    // Cannot silently win them.
    expect(css.indexOf("[data-jx-popover][data-jx-popover-open]")).toBeGreaterThan(
      css.indexOf("@layer jx-canvas-ua"),
    );
  });

  test("an open panel is labelled without a wrapper element", () => {
    expect(overlaySheet()).toContain("[data-jx-popover][data-jx-popover-open]::before");
  });

  test("the editing affordances no longer carry them", () => {
    // The split IS the fix: while these rules shipped inside the design/edit sheet, Stylebook and
    // A git-diff side renamed their overlay attributes with nothing to draw them.
    const css = editModeSheet();
    expect(css).not.toContain("data-jx-popover");
    expect(css).not.toContain("data-jx-dialog-open");
  });
});

describe("syncCanvasOverlayCss", () => {
  const sheet = () => document.head.querySelector(`#${CANVAS_OVERLAY_STYLE_ID}`);

  afterEach(() => {
    sheet()?.remove();
  });

  test("it goes in ahead of the page's CSS, so a page's own cascade layers beat it", () => {
    const page = document.createElement("style");
    page.textContent = "@layer base { a { color: red } }";
    document.head.append(page);
    syncCanvasOverlayCss(document);
    expect(document.head.firstElementChild).toBe(sheet()!);
    page.remove();
  });

  test("every render of every mode installs it, because every mode de-links", async () => {
    // The invariant this file exists to hold: an attribute renamed without its substitute rule is
    // An overlay that can never be drawn. `setCanvasDelinkPopovers`/`setCanvasDelinkCommands` are
    // Set in every mode, so this sheet is installed in every mode, Stylebook and git-diff included.
    for (const mode of CANVAS_MODES) {
      sheet()?.remove();
      const container = document.createElement("div");
      const handle = await renderResolvedDocument({
        container,
        doc: { children: [], tagName: "div" },
        docBase: "http://localhost:3000/page.json",
        mapperCtx: { ...ctx, canvasMode: mode },
        mode,
      });
      expect([mode, Boolean(sheet())]).toEqual([mode, true]);
      handle.dispose();
    }
  });

  test("every mode renders a $shadow component in the light DOM (§4.2)", async () => {
    // The canvas reads an instance's subtree from the document; a shadow root would hide it.
    await defineElement({
      $shadow: "open",
      children: [{ className: "inner", tagName: "p", textContent: "in" }],
      tagName: "sd-canvas-probe",
    });
    for (const mode of CANVAS_MODES) {
      const container = document.createElement("div");
      document.body.append(container);
      const handle = await renderResolvedDocument({
        container,
        doc: { children: [{ tagName: "sd-canvas-probe" }], tagName: "div" },
        docBase: "http://localhost:3000/page.json",
        mapperCtx: { ...ctx, canvasMode: mode },
        mode,
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      const probe = rendered(container, "sd-canvas-probe");
      expect([mode, probe.shadowRoot === null, probe.querySelector("p.inner") !== null]).toEqual([
        mode,
        true,
        true,
      ]);
      handle.dispose();
      container.remove();
    }
    setCanvasLightComponents(false);
  });

  test("it is idempotent", () => {
    syncCanvasOverlayCss(document);
    syncCanvasOverlayCss(document);
    expect(document.head.querySelectorAll(`#${CANVAS_OVERLAY_STYLE_ID}`)).toHaveLength(1);
  });

  test("a git-diff render renames the overlay attributes AND ships the rules that draw them", async () => {
    // The regression, end to end. A git-diff artboard renders a real project document with the
    // Tab's `popoverOpen`/`dialogOpen`, and is read side by side with a design artboard of the
    // Same document, so it must draw an overlay identically.
    const container = document.createElement("div");
    const handle = await renderResolvedDocument({
      container,
      dialogOpen: '["children",1]',
      doc: {
        children: [
          { attributes: { popover: "auto" }, children: ["panel"], tagName: "nav" },
          { attributes: { open: "" }, children: ["dialog"], tagName: "dialog" },
        ],
        tagName: "div",
      },
      docBase: "http://localhost:3000/page.json",
      mapperCtx: { ...ctx, canvasMode: "git-diff" },
      mode: "git-diff",
    });

    const nav = rendered(container, "nav");
    expect(nav.hasAttribute("popover")).toBe(false);
    expect(nav.dataset.jxPopover).toBe("auto");
    const dialog = rendered(container, "dialog");
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(dialog.dataset.jxDialogOpen).toBe("");

    const css = sheet()!.textContent!;
    expect(css).toContain("[data-jx-popover]:not([data-jx-popover-open])");
    expect(css).toContain("dialog[data-jx-dialog-open]");
    handle.dispose();
  });
});
