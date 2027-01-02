/**
 * Canvas live render — parent-side document resolution (`resolveCanvasDocument`) for the iframe
 * canvas host: page/layout wrapping with slot distribution, mapped-array path collection in edit
 * mode, content-mode component auto-discovery, and site-style passthrough. The realm-specific
 * render (buildScope/renderNode, $head/site-style DOM injection) now happens inside the iframe and
 * is unit-tested via tests/iframe-entry.test.ts — the legacy in-realm `renderCanvasLive` (and its
 * `makePathMapper`/`layoutElements`/`activeLayoutPath` bookkeeping) was removed with the legacy
 * canvas.
 */
import { installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resolveCanvasDocument } from "../src/canvas/canvas-live-render";
import { getNodeAtPath } from "../src/state";
import { invalidateLayoutCache } from "../src/site-context";
import { setExtensions } from "../src/format/format-host";
import { invalidateRepeaterSources } from "../src/canvas/repeater-sources";
import { loadComponentRegistry } from "../src/files/components";
import { activateTab, activeTab, closeAllTabs, openTab } from "../src/workspace/workspace";

import { STUDIO_PROJECT_URL } from "../src/surfaces/specimens";
import { isNodeObject, isString } from "@jxsuite/schema/guards";
import type { JxMutableNode, JsonValue } from "@jxsuite/schema/types";

// Happy-dom defaults to about:blank (origin "null"), which breaks docBase-relative URL math.
/* SAFETY: harness imports with-dom first, whose GlobalRegistrator.register() copies happy-dom's
   window members onto globalThis, `happyDOM` (the DetachedWindowAPI that owns setURL) among them. */
const { happyDOM } = globalThis as typeof globalThis & {
  happyDOM: { setURL: (url: string) => void };
};
happyDOM.setURL("http://localhost:3000/");

interface ResolveOpts {
  frontmatter?: Record<string, JsonValue>;
  documentPath?: string;
  mode?: string;
  /** The tab's own base canvas mode. It used to be an injected `getCanvasMode()` — see `resolve`. */
  canvasMode?: string;
}

beforeEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  resetStudioState();
  installMockPlatform();
  invalidateLayoutCache();
});

afterEach(async () => {
  closeAllTabs();
  // Reset the shared component registry (loadComponentRegistry reassigns it from the platform).
  installMockPlatform();
  await loadComponentRegistry();
});

/**
 * The element node at `index` of a resolved `children` or `$elements` slot. Throws when the slot is
 * a whole-slot repeater or the entry is text or a bare ref, which no case here resolves to.
 */
function nodeAt(slot: JxMutableNode["children"] | JxMutableNode["$elements"], index: number) {
  const entry = Array.isArray(slot) ? slot[index] : undefined;
  if (!isNodeObject(entry)) {
    throw new TypeError(`expected an element node at index ${index}`);
  }
  return entry;
}

const LAYOUT = {
  $elements: [{ tagName: "x-layout-marker" }],
  children: [
    { tagName: "header", textContent: "HDR" },
    { children: [{ tagName: "slot" }], tagName: "main" },
  ],
  tagName: "div",
};

// ─── resolveCanvasDocument (parent-side resolution for the iframe host) ─────────

describe("resolveCanvasDocument", () => {
  /*
   * The mode is set on the TAB, because that is where it lives. It used to be a module-level
   * `canvasMode` handed to `initCanvasLiveRender`, which is the test-shaped shadow of the defect:
   * the resolver asked one global question instead of asking the tab it was resolving.
   */
  async function resolve(docDef: JxMutableNode, opts: ResolveOpts = {}) {
    const tab = resetWorkspaceWithTab(docDef, {
      documentPath: opts.documentPath ?? "doc.json",
    });
    if (opts.mode) {
      tab.doc.mode = opts.mode;
    }
    if (opts.frontmatter) {
      tab.doc.content.frontmatter = opts.frontmatter;
    }
    // Design unless the case says otherwise: these cases were written against an injected
    // `getCanvasMode()` that answered "design", and the mode is a tab field now.
    tab.session.ui.canvasMode = opts.canvasMode ?? "design";
    return resolveCanvasDocument(tab.doc.document, tab);
  }

  test("resolves a simple page-less doc into renderDoc + docBase + mapperCtx", async () => {
    const result = await resolve({
      children: [{ children: ["hi"], tagName: "p" }],
      tagName: "div",
    });
    expect(result.renderDoc.tagName).toBe("div");
    expect(result.docBase).toContain("doc.json");
    expect(result.mapperCtx).toMatchObject({
      canvasMode: "design",
      layoutWrapped: false,
      pageContentPrefix: null,
    });
    expect(result.siteStyle).toBeNull();
  });

  test("returns the project's site style", async () => {
    resetStudioState({ projectConfig: { style: { "--brand": "#0f0", color: "red" } } });
    const result = await resolve({ children: [], tagName: "div" });
    expect(result.siteStyle).toEqual({ "--brand": "#0f0", color: "red" });
  });

  test("a surface of Studio's own project resolves with its specimen, and the tab's variant", async () => {
    resetStudioState({ projectConfig: { name: "Jx Studio", url: STUDIO_PROJECT_URL } });
    const surface = { documentPath: "src/surfaces/statusbar.json" };
    const plain = await resolve({ tagName: "div" }, surface);
    expect(plain.specimen).toEqual({ name: "statusbar", variant: null });
    // The variant is the tab's view state, read at resolution.
    const tab = resetWorkspaceWithTab({ tagName: "div" }, surface);
    tab.session.ui.specimenVariant = "no-document";
    const varied = await resolveCanvasDocument(tab.doc.document, tab);
    expect(varied.specimen).toEqual({ name: "statusbar", variant: "no-document" });
    // A surface with no specimen yet, and any other document of the project, have none.
    for (const documentPath of ["src/surfaces/shell.json", "pages/index.json"]) {
      const other = await resolve({ tagName: "div" }, { documentPath });
      expect(other.specimen, documentPath).toBeNull();
    }
  });

  test("no other project resolves a specimen, whatever its files are called", async () => {
    const surface = { documentPath: "src/surfaces/statusbar.json" };
    resetStudioState({ projectConfig: { name: "Jx UI Kit", url: "https://jxsuite.com/ui" } });
    const kit = await resolve({ tagName: "div" }, surface);
    expect(kit.specimen).toBeNull();
    resetStudioState({ projectConfig: {} });
    const unnamed = await resolve({ tagName: "div" }, surface);
    expect(unnamed.specimen).toBeNull();
    resetStudioState();
    const none = await resolve({ tagName: "div" }, surface);
    expect(none.specimen).toBeNull();
  });

  test("a repeater passes through with a sample item for its empty state", async () => {
    const result = await resolve(
      {
        children: [{ $prototype: "Array", map: { tagName: "li" } }],
        tagName: "div",
      },
      { canvasMode: "edit" },
    );
    expect(result.mapperCtx.canvasMode).toBe("edit");
    // The Array node reaches the frame as written: the runtime draws its rows (studio.md §4.5).
    expect(nodeAt(result.renderDoc.children, 0).$prototype).toBe("Array");
    // Nothing says what an item holds here, so there is no sample item to draw the template with.
    expect(result.rowSamples).toEqual({ '["children",0]': null });
  });

  test("wraps page documents in their layout", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    const result = await resolve(
      {
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Page content" }],
        tagName: "div",
      },
      { documentPath: "pages/home.json" },
    );
    expect(result.mapperCtx.layoutWrapped).toBe(true);
    expect(result.mapperCtx.pageContentPrefix).not.toBeNull();
  });

  test("marks every layout node with the FILE and its own path inside that file", async () => {
    // A bare `true` here is what made layout chrome unaddressable: the canvas could tell you had
    // Clicked something it could not edit, but not what, nor where to go and edit it.
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    const result = await resolve(
      {
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Page content" }],
        tagName: "div",
      },
      { documentPath: "pages/home.json" },
    );
    const root = result.renderDoc;
    // The `./` prefix is stripped, so the marker's file is a path navigateToComponent can open.
    expect(root.$__layout).toEqual({ file: "layouts/base.json", path: [] });
    const header = nodeAt(root.children, 0);
    expect(header.tagName).toBe("header");
    expect(header.$__layout).toEqual({ file: "layouts/base.json", path: ["children", 0] });
    // …down through $elements too (component refs the layout brings with it).
    expect(nodeAt(root.$elements, 0).$__layout).toEqual({
      file: "layouts/base.json",
      path: ["$elements", 0],
    });
    // The page's own node is NOT marked — that is the whole distinction.
    const main = nodeAt(root.children, 1);
    expect(nodeAt(main.children, 0).$__layout).toBeUndefined();
  });

  test("skips layout wrapping when the tab's showLayout toggle is off", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    const tab = resetWorkspaceWithTab(
      {
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Page content" }],
        tagName: "div",
      },
      { documentPath: "pages/home.json" },
    );
    tab.session.ui.showLayout = false;
    const result = await resolveCanvasDocument(tab.doc.document, tab);
    expect(result.mapperCtx.layoutWrapped).toBe(false);
    expect(result.mapperCtx.pageContentPrefix).toBeNull();
    const { children } = result.renderDoc;
    if (!Array.isArray(children)) {
      throw new TypeError("expected the unwrapped page's children array");
    }
    expect(children.some((c) => !isString(c) && c.tagName === "header")).toBe(false);
  });

  test("substitutes chosen preview params into renderDoc, leaving the source doc intact", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const tab = resetWorkspaceWithTab(
      {
        children: [],
        state: {
          product: { $prototype: "ContentEntry", id: { $ref: "#/$params/sku" } },
        },
        tagName: "div",
      },
      { documentPath: "pages/products/[sku].json" },
    );
    tab.session.ui.previewParams = { sku: "mini-trencher" };
    const result = await resolveCanvasDocument(tab.doc.document, tab);

    const { state } = result.renderDoc;
    expect(state?.product).toHaveProperty("id", "mini-trencher");
    expect(state?.$page).toEqual({
      params: { sku: "mini-trencher" },
      title: "Jx Site",
      url: "/products/mini-trencher",
    });
    // The tab's source document keeps its $ref (it is what gets edited and saved).
    expect(tab.doc.document.state?.product).toHaveProperty("id", { $ref: "#/$params/sku" });
  });

  test("a paged route is cut to the chosen page and $page carries the pager", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const tab = resetWorkspaceWithTab(
      {
        $paths: { paginate: { $ref: "#/state/posts" }, pageSize: 2 },
        children: [],
        state: { posts: [1, 2, 3, 4, 5] },
        tagName: "div",
      },
      { documentPath: "pages/blog/[page].json" },
    );
    tab.session.ui.previewParams = { page: "3" };
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.state?.posts).toEqual([5]);
    expect(renderDoc.state?.$page).toMatchObject({
      params: { page: "3" },
      pagination: { number: 3, pageCount: 3, prev: "/blog/2", next: null },
    });
    // The source document still holds the whole list.
    expect(tab.doc.document.state?.posts).toEqual([1, 2, 3, 4, 5]);
  });

  test("a paged route with no page chosen yet is drawn as page 1, so its pager is set on the first render", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const tab = resetWorkspaceWithTab(
      {
        $paths: { paginate: { $ref: "#/state/posts" }, pageSize: 2 },
        children: [],
        state: { posts: [1, 2, 3, 4, 5] },
        tagName: "div",
      },
      { documentPath: "pages/blog/[page].json" },
    );
    expect(tab.session.ui.previewParams).toEqual({});
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.state?.posts).toEqual([1, 2]);
    expect(renderDoc.state?.$page).toMatchObject({
      pagination: { number: 1, pageCount: 3, prev: null, next: "/blog/2" },
    });
    expect(tab.doc.document.state?.posts).toEqual([1, 2, 3, 4, 5]);
  });

  test("substitution composes with layout wrapping", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    const tab = resetWorkspaceWithTab(
      {
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Body" }],
        state: { entry: { id: { $ref: "#/$params/slug" } } },
        tagName: "div",
      },
      { documentPath: "pages/docs/[slug].json" },
    );
    tab.session.ui.previewParams = { slug: "intro" };
    const result = await resolveCanvasDocument(tab.doc.document, tab);

    expect(result.mapperCtx.layoutWrapped).toBe(true);
    expect(result.renderDoc.state?.entry).toHaveProperty("id", "intro");
  });

  test("a component's test values are state values set for the canvas, and the source doc is intact", async () => {
    const tab = resetWorkspaceWithTab(
      {
        children: [{ tagName: "h3", textContent: "${state.title}" }],
        state: {
          count: { default: 3, type: "number" },
          greet: { $prototype: "Function", body: "" },
          title: "Hello",
        },
        tagName: "x-card",
      },
      { documentPath: "components/x-card.json" },
    );
    tab.session.ui.stateValues = { count: 7, greet: "never", title: "Test drive" };
    const result = await resolveCanvasDocument(tab.doc.document, tab);

    const { state } = result.renderDoc;
    // Every value goes in as the entry's `default` (what buildScope reads); a behavioral entry is
    // Never overridden.
    expect(state?.title).toEqual({ default: "Test drive" });
    expect(state?.count).toEqual({ default: 7, type: "number" });
    expect(state?.greet).toEqual({ $prototype: "Function", body: "" });
    // The tab's source document keeps its authored defaults (it is what gets edited and saved).
    const srcState = tab.doc.document.state;
    expect(srcState?.title).toBe("Hello");
    expect(srcState?.count).toEqual({ default: 3, type: "number" });
  });

  test("a component definition is drawn with the project's pure formulas under its own state (spec.md §13.4)", async () => {
    const double = {
      $expression: { operator: "*", target: { $ref: "$args/n" }, value: 2 },
      parameters: ["n"],
    };
    const own = {
      $expression: { operator: "*", target: { $ref: "$args/n" }, value: 3 },
      parameters: ["n"],
    };
    resetStudioState({
      isSiteProject: true,
      projectConfig: { state: { brand: "Acme", double, triple: double } },
    });
    const tab = resetWorkspaceWithTab(
      { children: [], state: { title: "Hello", triple: own }, tagName: "x-card" },
      { documentPath: "components/x-card.json" },
    );
    const result = await resolveCanvasDocument(tab.doc.document, tab);

    // What every component the frame instantiates inherits: the formulas, never the data.
    expect(Object.keys(result.projectFormulas ?? {})).toEqual(["double", "triple"]);
    // The definition itself: the site context (§3.6, `$site` and the project's data) and the formulas
    // Under its own entries, which win. It has no page, so no `$page`.
    expect(Object.keys(result.renderDoc.state ?? {})).toEqual([
      "double",
      "triple",
      "title",
      "$site",
      "brand",
    ]);
    expect(result.renderDoc.state).not.toHaveProperty("$page");
    expect(result.renderDoc.state?.triple).toEqual(own);
    // The tab's source document is what gets saved, and gained nothing.
    expect(Object.keys(tab.doc.document.state ?? {})).toEqual(["title", "triple"]);
  });

  test("a project without formulas leaves a component definition's state alone", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: { state: { brand: "Acme" } } });
    const tab = resetWorkspaceWithTab(
      { children: [], state: { title: "Hello" }, tagName: "x-card" },
      { documentPath: "components/x-card.json" },
    );
    const result = await resolveCanvasDocument(tab.doc.document, tab);
    expect(result.projectFormulas).toEqual({});
    // The project's data reaches the definition as the site context does (§3.6), beside its own state.
    expect(Object.keys(result.renderDoc.state ?? {})).toEqual(["title", "$site", "brand"]);
  });

  test("auto-discovers project components in content mode and adds them to $elements", async () => {
    installMockPlatform({
      discoverComponents: async () => [
        { path: "components/x-card-live.json", source: "jx", tagName: "x-card-live" },
      ],
    });
    await loadComponentRegistry();
    const result = await resolve(
      { children: [{ tagName: "x-card-live" }], tagName: "div" },
      { documentPath: "content/home.md", mode: "content" },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? undefined : e.$ref));
    expect(refs.some((r) => r?.includes("components/x-card-live.json"))).toBe(true);
  });

  test("hands the frame a declared import whose component is gone, so it can say so", async () => {
    installMockPlatform({
      discoverComponents: async () => [
        { path: "components/x-card-live.json", source: "jx", tagName: "x-card-live" },
      ],
    });
    await loadComponentRegistry();
    const result = await resolve(
      { children: [{ tagName: "gone-card" }], tagName: "div" },
      {
        documentPath: "content/home.md",
        frontmatter: {
          $elements: [
            { $ref: "../components/gone-card.jxn" },
            { $ref: "../components/unused-card.jxn" },
          ],
        },
        mode: "content",
      },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? undefined : e.$ref));
    expect(refs).toEqual(["../components/gone-card.jxn"]);
  });

  test("still hands the frame an undeclared component that has since been deleted", async () => {
    let found = [
      { path: "components/x-card-gone.json", source: "jx" as const, tagName: "x-card-gone" },
    ];
    installMockPlatform({ discoverComponents: async () => found });
    await loadComponentRegistry();
    found = [];
    await loadComponentRegistry();
    const result = await resolve(
      { children: [{ tagName: "x-card-gone" }], tagName: "div" },
      { documentPath: "layouts/base.json" },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? undefined : e.$ref));
    expect(refs).toEqual(["../components/x-card-gone.json#x-card-gone"]);
  });

  test("auto-discovers project components in a layout opened directly (no content mode)", async () => {
    installMockPlatform({
      discoverComponents: async () => [
        { path: "components/x-card-live.json", source: "jx", tagName: "x-card-live" },
      ],
    });
    await loadComponentRegistry();
    // A layout opened on its own is not a page (no layoutWrapped) and a plain .json file never
    // Sets content mode, yet its custom-element tags must still be registered for the canvas.
    const result = await resolve(
      { children: [{ tagName: "x-card-live" }], tagName: "div" },
      { documentPath: "layouts/base.json" },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? undefined : e.$ref));
    expect(refs.some((r) => r?.includes("components/x-card-live.json"))).toBe(true);
  });

  test("auto-discovery reaches a component used only as a list's row or a $switch case", async () => {
    installMockPlatform({
      discoverComponents: async () => [
        { path: "components/x-row.json", source: "jx", tagName: "x-row" },
        { path: "components/x-case.json", source: "jx", tagName: "x-case" },
        { path: "components/x-legacy.json", source: "jx", tagName: "x-legacy" },
      ],
    });
    await loadComponentRegistry();
    const result = await resolve(
      {
        children: [
          { $prototype: "Array", items: [1], map: { tagName: "x-row" } },
          { $switch: "a", cases: { a: { tagName: "x-case" } }, tagName: "div" },
          {
            children: { $prototype: "Array", items: [1], map: { tagName: "x-legacy" } },
            tagName: "ul",
          },
        ],
        tagName: "div",
      },
      // The edit transform keeps every repeater as written, which is where the walk used to stop.
      { canvasMode: "edit", documentPath: "layouts/base.json" },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? undefined : e.$ref));
    for (const tag of ["x-row", "x-case", "x-legacy"]) {
      expect(refs.some((r) => r?.includes(`components/${tag}.json`))).toBe(true);
    }
  });

  test("a page is drawn with the $site and $page the build injects", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: {
        i18n: { defaultLocale: "en", locales: ["en", "ar"], routing: "prefix-except-default" },
        name: "Atrium",
      },
    });
    const result = await resolve(
      { children: [], state: { own: 1 }, tagName: "main", title: "Visit" },
      { canvasMode: "edit", documentPath: "pages/ar/visit.json" },
    );
    expect(result.renderDoc.state?.$page).toMatchObject({
      locale: "ar",
      title: "Visit",
      url: "/ar/visit",
    });
    expect(result.renderDoc.state?.$site).toMatchObject({ name: "Atrium" });
    expect(result.renderDoc.state?.own).toBe(1);
  });

  describe("a page's title is not its root element's tooltip (site-architecture.md §8.1)", () => {
    const TITLED_LAYOUT = { ...LAYOUT, title: "Layout T" };
    const WRAPPED = {
      $layout: "./layouts/base.json",
      children: [{ tagName: "p", textContent: "Page content" }],
      tagName: "div",
      title: "Home",
    };

    test("a page's title never reaches the render root, and the tab's document keeps it", async () => {
      for (const canvasMode of ["design", "edit"]) {
        resetStudioState({ isSiteProject: true, projectConfig: {} });
        const tab = resetWorkspaceWithTab(
          { children: ["Hi"], tagName: "main", title: "Hello" },
          { documentPath: "pages/home.json" },
        );
        tab.session.ui.canvasMode = canvasMode;
        const result = await resolveCanvasDocument(tab.doc.document, tab);
        expect(result.renderDoc.title).toBeUndefined();
        expect(result.renderDoc.state?.$page).toMatchObject({ title: "Hello" });
        expect(tab.doc.document.title).toBe("Hello");
      }
    });

    test("with the layout shown or hidden, the root carries no title", async () => {
      resetStudioState({ isSiteProject: true, projectConfig: {} });
      installMockPlatform({}, { "layouts/base.json": JSON.stringify(TITLED_LAYOUT) });
      const tab = resetWorkspaceWithTab(WRAPPED, { documentPath: "pages/home.json" });
      const shown = await resolveCanvasDocument(tab.doc.document, tab);
      expect(shown.mapperCtx.layoutWrapped).toBe(true);
      expect(shown.renderDoc.title).toBeUndefined();
      tab.session.ui.showLayout = false;
      const hidden = await resolveCanvasDocument(tab.doc.document, tab);
      expect(hidden.mapperCtx.layoutWrapped).toBe(false);
      expect(hidden.renderDoc.title).toBeUndefined();
    });

    test("a layout opened on its own renders without its title", async () => {
      resetStudioState({ isSiteProject: true, projectConfig: {} });
      const result = await resolve(TITLED_LAYOUT, { documentPath: "layouts/base.json" });
      expect(result.renderDoc.title).toBeUndefined();
    });

    test("a component's title stays its tooltip", async () => {
      resetStudioState({ isSiteProject: true, projectConfig: {} });
      const result = await resolve(
        { children: ["Card"], tagName: "x-card", title: "A card" },
        { documentPath: "components/x-card.json" },
      );
      expect(result.renderDoc.title).toBe("A card");
    });

    test("chosen route parameters still give the page context its title", async () => {
      resetStudioState({ isSiteProject: true, projectConfig: {} });
      const tab = resetWorkspaceWithTab(
        { children: [], tagName: "div", title: "Hello" },
        { documentPath: "pages/products/[sku].json" },
      );
      tab.session.ui.previewParams = { sku: "mini-trencher" };
      const result = await resolveCanvasDocument(tab.doc.document, tab);
      expect(result.renderDoc.state?.$page).toMatchObject({ title: "Hello" });
      expect(result.renderDoc.title).toBeUndefined();
    });
  });

  test("Edit resolves the collection a repeater reads, and every mode an extension class", async () => {
    const asked: string[] = [];
    installMockPlatform({
      resolveClass: async (body) => {
        asked.push(String(body.$src));
        return body.$prototype === "ContentEntry" ? { id: "nav" } : [{ t: "first" }];
      },
    });
    setExtensions([
      {
        classes: [{ name: "ContentEntry", path: "/ext/ContentEntry.class.json" }],
        contributions: [],
        name: "@jxsuite/parser",
        specifier: "@jxsuite/parser",
      },
    ]);
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    invalidateRepeaterSources();
    const page: JxMutableNode = {
      children: [{ $prototype: "Array", items: { $ref: "#/state/rows" }, map: { tagName: "li" } }],
      state: {
        nav: { $prototype: "ContentEntry", id: "nav" },
        rows: { $prototype: "ContentCollection", $src: "@x/C.class.json", contentType: "rows" },
      },
      tagName: "main",
    };
    const edit = await resolve(page, { canvasMode: "edit", documentPath: "pages/index.json" });
    expect(edit.renderDoc.state?.rows).toEqual([{ t: "first" }]);
    expect(edit.renderDoc.state?.nav).toEqual({ id: "nav" });
    expect(edit.renderDoc.imports?.ContentEntry).toBe("/ext/ContentEntry.class.json");
    invalidateRepeaterSources();
    asked.length = 0;
    const design = await resolve(page, { canvasMode: "design", documentPath: "pages/index.json" });
    // Design bakes the same class: the extension class is resolved first, then the repeater's list.
    expect(asked).toEqual(["/ext/ContentEntry.class.json", "@x/C.class.json"]);
    expect(design.renderDoc.state?.nav).toEqual({ id: "nav" });
    expect(design.renderDoc.state?.rows).toEqual([{ t: "first" }]);
  });

  test("a host with no backend names the collections it cannot resolve, and nothing otherwise", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    invalidateRepeaterSources();
    const page: JxMutableNode = {
      children: [
        { $prototype: "Array", items: { $ref: "#/state/rows" }, map: { tagName: "li" } },
        { $prototype: "Array", items: { $ref: "#/state/more" }, map: { tagName: "li" } },
        { children: "${state.rows.map((row) => row.t)}", tagName: "ul" },
      ],
      state: {
        more: { $prototype: "ContentCollection", $src: "@x/C.class.json", contentType: "more" },
        rows: { $prototype: "ContentCollection", $src: "@x/C.class.json", contentType: "rows" },
      },
      tagName: "main",
    };
    // The cloud: no `resolveClass`. Both collections are named once each, however many lists read them.
    installMockPlatform();
    const cloud = await resolve(page, { canvasMode: "edit", documentPath: "pages/index.json" });
    expect(cloud.unresolvedSources.toSorted()).toEqual(["more", "rows"]);
    // The entries reach the frame as written, so each list draws its template row.
    expect(cloud.renderDoc.state?.rows).toEqual(page.state?.rows);

    installMockPlatform({ resolveClass: () => Promise.resolve([{ t: "first" }]) });
    const local = await resolve(page, { canvasMode: "edit", documentPath: "pages/index.json" });
    expect(local.unresolvedSources).toEqual([]);
    // The list a computed child reads is resolved before the render, like a repeater's.
    expect(local.renderDoc.state?.rows).toEqual([{ t: "first" }]);
    const plain = await resolve({ tagName: "div" }, { canvasMode: "edit" });
    expect(plain.unresolvedSources).toEqual([]);
  });

  test("a host whose backend refuses a collection names it too, beside the ones it resolved", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    invalidateRepeaterSources();
    const page: JxMutableNode = {
      children: [
        { $prototype: "Array", items: { $ref: "#/state/rows" }, map: { tagName: "li" } },
        { $prototype: "Array", items: { $ref: "#/state/local" }, map: { tagName: "li" } },
      ],
      state: {
        // A project-local class: the cloud's backend answers 404 `class_not_resolvable` for one.
        local: { $prototype: "Local", $src: "./local.class.json" },
        rows: { $prototype: "ContentCollection", $src: "@x/C.class.json", contentType: "rows" },
      },
      tagName: "main",
    };
    installMockPlatform({
      resolveClass: (body) =>
        body.$src === "./local.class.json"
          ? Promise.reject(new Error("class_not_resolvable"))
          : Promise.resolve([{ t: "first" }]),
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const out = await resolve(page, { canvasMode: "edit", documentPath: "pages/index.json" });
      expect(out.unresolvedSources).toEqual(["local"]);
      expect(out.renderDoc.state?.rows).toEqual([{ t: "first" }]);
      // The refused entry reaches the frame as written, and its list draws its template row.
      expect(out.renderDoc.state?.local).toEqual(page.state?.local);
    } finally {
      warn.mockRestore();
    }
  });

  test("a state value set for the canvas is drawn in place of the document's, which is untouched", async () => {
    const component: JxMutableNode = {
      children: [{ $switch: { $ref: "#/state/view" }, cases: {}, tagName: "div" }],
      state: {
        count: 1,
        view: { default: "closed", enum: ["closed", "open"], type: "string" },
      },
      tagName: "x-menu",
    };
    const tab = resetWorkspaceWithTab(component, { documentPath: "components/x-menu.json" });
    tab.session.ui.canvasMode = "edit";
    tab.session.ui.stateValues = { count: 9, gone: true, view: "open" };
    const before = JSON.stringify(tab.doc.document);
    const edit = await resolveCanvasDocument(tab.doc.document, tab);
    expect(edit.renderDoc.state?.view).toEqual({
      default: "open",
      enum: ["closed", "open"],
      type: "string",
    });
    expect(edit.renderDoc.state?.count).toEqual({ default: 9 });
    // A value whose entry the document does not declare is applied to nothing.
    expect(edit.renderDoc.state).not.toHaveProperty("gone");
    // Not written: the document holds what it held, and is still clean.
    expect(JSON.stringify(tab.doc.document)).toBe(before);
    expect(tab.doc.dirty).toBe(false);

    // Cleared, the next render is the document's own again.
    tab.session.ui.stateValues = {};
    const cleared = await resolveCanvasDocument(tab.doc.document, tab);
    expect(cleared.renderDoc.state?.view).toEqual(component.state?.view);
  });

  test("a $switch case chosen for the canvas is drawn in place of the live one, and the document is untouched", async () => {
    const tabs: JxMutableNode = {
      children: [
        {
          $switch: { $ref: "#/state/tab" },
          cases: { one: { tagName: "p" }, two: { tagName: "p" } },
          tagName: "section",
        },
      ],
      state: { tab: "one" },
      tagName: "x-tabs",
    };
    const tab = resetWorkspaceWithTab(tabs, { documentPath: "components/x-tabs.json" });
    tab.session.ui.canvasMode = "edit";
    tab.session.ui.switchCases = { '["children",0]': "two" };
    const before = JSON.stringify(tab.doc.document);
    const edit = await resolveCanvasDocument(tab.doc.document, tab);
    const drawn = getNodeAtPath(edit.renderDoc, ["children", 0]);
    expect(drawn?.$switch).toEqual({ $ref: "#/state/$__case:0" });
    expect(edit.renderDoc.state?.["$__case:0"]).toEqual({ default: "two" });
    // The document's own discriminant and state are as they were.
    expect(edit.renderDoc.state?.tab).toBe("one");
    expect(JSON.stringify(tab.doc.document)).toBe(before);
    expect(tab.doc.dirty).toBe(false);

    // Cleared, the switch reads what the page reads.
    tab.session.ui.switchCases = {};
    const cleared = await resolveCanvasDocument(tab.doc.document, tab);
    expect(getNodeAtPath(cleared.renderDoc, ["children", 0])?.$switch).toEqual({
      $ref: "#/state/tab",
    });
    expect(cleared.renderDoc.state).not.toHaveProperty("$__case:0");
  });

  test("the titles a project's schemas give row fields ride with the render, and name its chips", async () => {
    resetStudioState({
      projectConfig: {
        content: {
          posts: { schema: { properties: { date: { title: "Post date", type: "string" } } } },
        },
      },
    });
    const list: JxMutableNode = {
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/posts" },
          map: { tagName: "time", textContent: "${item.data.date}" },
        },
      ],
      state: { posts: { $prototype: "ContentCollection", contentType: "posts" } },
      tagName: "main",
    };
    const tab = resetWorkspaceWithTab(list, { documentPath: "components/x-list.json" });
    tab.session.ui.canvasMode = "edit";
    const edit = await resolveCanvasDocument(tab.doc.document, tab);
    expect(edit.tagTitles).toEqual({ "item.data.date": "Post date" });
    expect(JSON.stringify(edit.renderDoc)).toContain('"label":"Post date"');
  });

  test("a page drawn inside its layout names its chips by the same titles", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: {
        content: {
          posts: { schema: { properties: { date: { title: "Post date", type: "string" } } } },
        },
      },
    });
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    const page: JxMutableNode = {
      $layout: "./layouts/base.json",
      children: [
        {
          $prototype: "Array",
          items: { $ref: "#/state/posts" },
          map: { tagName: "time", textContent: "${item.data.date}" },
        },
      ],
      state: { posts: { $prototype: "ContentCollection", contentType: "posts" } },
      tagName: "div",
    };
    const tab = resetWorkspaceWithTab(page, { documentPath: "pages/home.json" });
    tab.session.ui.canvasMode = "edit";
    const result = await resolveCanvasDocument(tab.doc.document, tab);
    expect(result.mapperCtx.layoutWrapped).toBe(true);
    expect(result.tagTitles).toEqual({ "item.data.date": "Post date" });
    expect(JSON.stringify(result.renderDoc)).toContain('"label":"Post date"');
  });

  test("registers the components a component uses, transitively", async () => {
    /* A card renders a panel, which renders an icon: none of the three declares `$elements`, and
       only the card appears in the page. Its panel used to stay an empty, unregistered tag. */
    installMockPlatform({
      discoverComponents: async () => [
        { path: "components/x-card.json", source: "jx", tagName: "x-card", uses: ["x-panel"] },
        { path: "components/x-panel.json", source: "jx", tagName: "x-panel", uses: ["x-icon"] },
        { path: "components/x-icon.json", source: "jx", tagName: "x-icon" },
        { path: "components/x-unused.json", source: "jx", tagName: "x-unused" },
      ],
    });
    await loadComponentRegistry();
    const result = await resolve(
      { children: [{ tagName: "x-card" }], tagName: "div" },
      { documentPath: "content/home.md", mode: "content" },
    );
    const refs = (result.renderDoc.$elements ?? []).map((e) => (isString(e) ? "" : String(e.$ref)));
    for (const tag of ["x-card", "x-panel", "x-icon"]) {
      expect(refs.some((r) => r.endsWith(`components/${tag}.json`))).toBe(true);
    }
    expect(refs.some((r) => r.includes("x-unused"))).toBe(false);
  });

  test("injects $site and $page into a page, without touching the source document's state", async () => {
    // A layout binding `${state.$page.url}` threw on the canvas, and blanked the whole page.
    resetStudioState({
      isSiteProject: true,
      projectConfig: { name: "Avunu", state: { tagLabels: { ai: "AI" } }, url: "https://x.test" },
    });
    const doc: JxMutableNode = { children: [], state: { own: 1 }, tagName: "div", title: "About" };
    const result = await resolve(doc, { documentPath: "pages/about/index.md" });
    const state = result.renderDoc.state ?? {};
    expect(state.$page).toMatchObject({ title: "About", url: "/about" });
    expect(state.$site).toMatchObject({ name: "Avunu", url: "https://x.test" });
    expect(state.tagLabels).toEqual({ ai: "AI" });
    expect(state.own).toBe(1);
    expect(Object.keys(activeTab.value!.doc.document.state ?? {})).toEqual(["own"]);
  });
});

// ─── The render is OF a tab, not of "the active tab" ──────────────────────────

describe("the resolution belongs to the tab it was given", () => {
  /*
   * `resolveCanvasDocument` opened with `const tab = activeTab.value` and took its mode from an
   * injected `getCanvasMode()` — the focused pane's, one layer down — while its caller had already
   * resolved the right tab with `tabOfPane(surface.paneId)` and threaded that tab's id all the way
   * down to it. So the moment two panes were drawn, the pane that did not have focus was resolved
   * against the pane that did, in six values at once.
   *
   * The mode is the one with teeth: it decides the frame's sheets, its caret and the coordinate
   * space of every stamped path, so an Edit pane beside a Design pane must be drawn in Edit.
   */
  async function twoTabs() {
    closeAllTabs();
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const focused = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/index.json",
      id: "focused-page",
    });
    const side = openTab({
      document: { children: [], state: { title: "Card" }, tagName: "x-card" },
      documentPath: "components/x-card.json",
      id: "side-component",
    });
    // `openTab` leaves the newest focused; put the keyboard back on the page, which is the
    // Arrangement that used to hand the component the page's answers.
    activateTab(focused.id);
    expect(activeTab.value?.id).toBe("focused-page");
    return { focused, side };
  }

  test("docBase, isPage and canvasMode all come from the tab, not from the focus", async () => {
    const { focused, side } = await twoTabs();
    focused.session.ui.canvasMode = "design";
    side.session.ui.canvasMode = "edit";
    side.session.ui.stateValues = { title: "Test drive" };

    const result = await resolveCanvasDocument(side.doc.document, side);

    console.log(
      `[canvas-live-render] focus=${activeTab.value?.documentPath} (design) ` +
        `resolved-for=${side.documentPath} (edit) → docBase=${result.docBase} ` +
        `mode=${result.mapperCtx.canvasMode}`,
    );
    expect(result.docBase).toContain("components/x-card.json");
    expect(result.docBase).not.toContain("pages/index.json");
    // Edit, not the focused pane's "design".
    expect(result.mapperCtx.canvasMode).toBe("edit");
    // And the side tab's own test values were applied, not the focused tab's.
    expect(result.renderDoc.state?.title).toEqual({ default: "Test drive" });
  });

  test("the reverse: the focused pane in Edit does not put a Design pane in Edit", async () => {
    const { focused, side } = await twoTabs();
    focused.session.ui.canvasMode = "edit";
    side.session.ui.canvasMode = "design";

    const result = await resolveCanvasDocument(side.doc.document, side);
    expect(result.mapperCtx.canvasMode).toBe("design");
  });

  test("showLayout is the side tab's toggle, not the focused tab's", async () => {
    installMockPlatform({}, { "layouts/base.json": JSON.stringify(LAYOUT) });
    closeAllTabs();
    resetStudioState({ isSiteProject: true, projectConfig: {} });
    const focused = openTab({
      document: { children: [], tagName: "div" },
      documentPath: "pages/index.json",
      id: "focused-page",
    });
    const side = openTab({
      document: {
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Body" }],
        tagName: "div",
      },
      documentPath: "pages/about.json",
      id: "side-page",
    });
    side.session.ui.showLayout = false;
    focused.session.ui.showLayout = true;
    activateTab(focused.id);

    const result = await resolveCanvasDocument(side.doc.document, side);
    expect(result.mapperCtx.layoutWrapped).toBe(false);
  });
});
