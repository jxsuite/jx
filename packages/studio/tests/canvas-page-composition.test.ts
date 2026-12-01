/**
 * How the canvas composes a page and the documents around it (studio.md §4.1): the page gets the
 * build's context, a layout or a component gets the site context and no `$page`, and the tab's own
 * document is never written by a render.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { resolveCanvasDocument } from "../src/canvas/canvas-live-render";
import { invalidateLayoutCache } from "../src/site-context";
import { closeAllTabs, openTab } from "../src/workspace/workspace";
import type { JxMutableNode } from "@jxsuite/schema/types";

// A document's base URL is formed against the origin, which happy-dom leaves as about:blank.
/* SAFETY: the harness imports with-dom first, whose GlobalRegistrator.register() copies happy-dom's
   window members onto globalThis, `happyDOM` (the DetachedWindowAPI that owns setURL) among them. */
const { happyDOM } = globalThis as typeof globalThis & {
  happyDOM: { setURL: (url: string) => void };
};
happyDOM.setURL("http://localhost:3000/");

const PAGE: JxMutableNode = { children: [], tagName: "main" };

beforeEach(() => {
  invalidateLayoutCache();
});

afterEach(() => {
  closeAllTabs();
});

describe("a page on the canvas", () => {
  test("carries $site and $page, and project state reaches it under the page's own entry", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: {
        name: "Ctx",
        state: { greeting: "hi", theme: "dark" },
        url: "https://ex.com",
      },
    });
    installMockPlatform({}, {});
    const tab = resetWorkspaceWithTab(
      { ...PAGE, state: { greeting: "page" } },
      { documentPath: "pages/about.json" },
    );
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.state?.theme).toBe("dark");
    expect(renderDoc.state?.greeting).toBe("page");
    expect(renderDoc.state?.$site).toMatchObject({ name: "Ctx", url: "https://ex.com" });
    expect(renderDoc.state?.$page).toMatchObject({ title: "Ctx", url: "/about" });
  });

  test("imports and $elements merge by the build's rule, the page's import winning", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { $elements: ["x-proj"], imports: { helpers: "./h.ts", lit: "lit" } },
    });
    installMockPlatform({}, {});
    const tab = resetWorkspaceWithTab(
      { ...PAGE, $elements: ["x-page"], imports: { lit: "npm:mine" } },
      { documentPath: "pages/about.json" },
    );
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.imports?.lit).toBe("npm:mine");
    expect(renderDoc.imports?.helpers).toBe("./h.ts");
    expect(renderDoc.$elements).toEqual(expect.arrayContaining(["x-proj", "x-page"]));
  });

  test("a page's render writes nothing into the tab's own document", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { imports: { B: "./b.ts" }, state: { y: 1 }, $elements: ["x-proj"] },
    });
    installMockPlatform({}, {});
    const tab = resetWorkspaceWithTab(
      { ...PAGE, $elements: ["x-el"], imports: { A: "./a.ts" }, state: { x: 1 } },
      { documentPath: "pages/about.json" },
    );
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(Object.keys(tab.doc.document.imports ?? {})).toEqual(["A"]);
    expect(Object.keys(tab.doc.document.state ?? {})).toEqual(["x"]);
    expect(tab.doc.document.$elements).toEqual(["x-el"]);
    expect(renderDoc.imports).toMatchObject({ A: "./a.ts", B: "./b.ts" });
    expect(renderDoc.state?.y).toBe(1);
  });

  test("a format-backed page takes its title and description from its frontmatter", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: { name: "Ctx" } });
    installMockPlatform({}, {});
    closeAllTabs();
    const tab = openTab({
      document: { children: [], tagName: "main" },
      documentPath: "pages/contact.jxn",
      frontmatter: {
        $head: [{ attributes: { content: "Write to us", name: "description" }, tagName: "meta" }],
        title: "Contact",
      },
      id: "pages/contact.jxn",
    });
    tab.session.ui.canvasMode = "edit";
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.state?.$page).toMatchObject({
      description: "Write to us",
      title: "Contact",
      url: "/contact",
    });
  });

  test("an underscore file under pages/ is a component, with no page context", async () => {
    resetStudioState({ isSiteProject: true, projectConfig: { name: "Ctx" } });
    installMockPlatform({}, {});
    const tab = resetWorkspaceWithTab(
      { ...PAGE, state: {} },
      { documentPath: "pages/blog/_card.json" },
    );
    const { renderDoc, mapperCtx } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(mapperCtx.layoutWrapped).toBe(false);
    expect(renderDoc.state?.$page).toBeUndefined();
  });
});

describe("a document that is not a page on the canvas", () => {
  test("a layout opened on its own gets the site context and no $page", async () => {
    resetStudioState({
      isSiteProject: true,
      projectConfig: { name: "Ctx", state: { theme: "dark" } },
    });
    installMockPlatform({}, {});
    const tab = resetWorkspaceWithTab(
      { children: [], state: {}, tagName: "div" },
      { documentPath: "layouts/base.json" },
    );
    const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
    expect(renderDoc.state?.$site).toMatchObject({ name: "Ctx" });
    expect(renderDoc.state?.theme).toBe("dark");
    expect(renderDoc.state).not.toHaveProperty("$page");
  });
});
