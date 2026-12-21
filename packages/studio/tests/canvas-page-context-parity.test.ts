/**
 * The canvas and the live preview answer `$site` and `$page` the same way (studio.md §4.1): one
 * project, one set of files, composed twice, once by the canvas's render and once by the live
 * preview's `composePage`, which the build's context injection is held to. A difference here is a
 * binding that reads differently on the canvas than in the page the author sees.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { resolveCanvasDocument } from "../src/canvas/canvas-live-render";
import { invalidateLayoutCache } from "../src/site-context";
import { closeAllTabs } from "../src/workspace/workspace";
import { composePage, routeTable } from "@jxsuite/site/compose";
import { routeForPage } from "@jxsuite/site/page-index";
import type { SiteIO } from "@jxsuite/site/compose";
import type { JxMutableNode, ProjectConfig } from "@jxsuite/schema/types";

/* SAFETY: the harness imports with-dom first, whose GlobalRegistrator.register() copies happy-dom's
   window members onto globalThis, `happyDOM` (the DetachedWindowAPI that owns setURL) among them. */
const { happyDOM } = globalThis as typeof globalThis & {
  happyDOM: { setURL: (url: string) => void };
};
happyDOM.setURL("http://localhost:3000/");

const CONFIG: ProjectConfig = {
  i18n: { defaultLocale: "en", locales: ["en", "fr-CA"] },
  name: "Atrium",
  state: { theme: "dark" },
  url: "https://ex.com",
};

const FILES = new Map<string, string>([
  [
    "pages/about.json",
    JSON.stringify({
      children: [{ children: ["About"], tagName: "h1" }],
      state: { greeting: "hi" },
      tagName: "main",
      title: "About",
    }),
  ],
  [
    "pages/blog/[slug].json",
    JSON.stringify({
      $translationKey: "post",
      children: [{ children: ["Post"], tagName: "h1" }],
      tagName: "main",
    }),
  ],
  [
    "pages/fr-CA/about.json",
    JSON.stringify({
      children: [{ children: ["À propos"], tagName: "h1" }],
      tagName: "main",
      title: "À propos",
    }),
  ],
]);

const io: SiteIO = {
  paths: () => [...FILES.keys()],
  read: async (path) => FILES.get(path) ?? null,
};

beforeEach(() => {
  invalidateLayoutCache();
  document.body.innerHTML = "";
});

afterEach(() => {
  closeAllTabs();
});

/** The `$page` and `$site` the live preview composes for one URL, as the build would give them. */
async function preview(sourcePath: string, params: Record<string, string>) {
  const route = routeTable(io.paths()).find((entry) => entry.sourcePath === sourcePath);
  if (!route) {
    throw new Error(`${sourcePath} is not routed`);
  }
  const composed = await composePage(io, route, CONFIG, params);
  return { $page: composed.doc.state?.$page, $site: composed.doc.state?.$site };
}

/** The `$page` and `$site` the canvas draws the same page with, when a value is chosen for it. */
async function canvas(sourcePath: string, params: Record<string, string>) {
  resetStudioState({ isSiteProject: true, projectConfig: CONFIG, projectRoot: "/atrium" });
  installMockPlatform({}, Object.fromEntries(FILES));
  const doc: JxMutableNode = JSON.parse(FILES.get(sourcePath) ?? "{}");
  const tab = resetWorkspaceWithTab(doc, { documentPath: sourcePath });
  tab.session.ui.previewParams = params;
  const { renderDoc } = await resolveCanvasDocument(tab.doc.document, tab);
  return { $page: renderDoc.state?.$page, $site: renderDoc.state?.$site };
}

describe("the canvas and the live preview", () => {
  test("a static page's $page and $site are the same", async () => {
    const drawn = await canvas("pages/about.json", {});
    const composed = await preview("pages/about.json", {});
    expect(drawn.$page).toEqual(composed.$page);
    expect(drawn.$site).toEqual(composed.$site);
    expect(drawn.$page).toMatchObject({ title: "About", url: "/about" });
  });

  test("a localised page's $page carries the same alternates, locale and direction", async () => {
    const drawn = await canvas("pages/fr-CA/about.json", {});
    const composed = await preview("pages/fr-CA/about.json", {});
    expect(drawn.$page).toEqual(composed.$page);
    expect(drawn.$page).toMatchObject({ locale: "fr-CA", url: "/fr-CA/about" });
    // Both pages declare the key `about`, so each lists the other, in tag order.
    expect(drawn.$page).toMatchObject({
      alternates: [
        { code: "en", current: false, url: "/about" },
        { code: "fr-CA", current: true, url: "/fr-CA/about" },
      ],
    });
  });

  test("a dynamic page with a chosen value has the same concrete $page", async () => {
    const drawn = await canvas("pages/blog/[slug].json", { slug: "hello" });
    const composed = await preview("pages/blog/[slug].json", { slug: "hello" });
    expect(drawn.$page).toEqual(composed.$page);
    expect(drawn.$page).toMatchObject({ params: { slug: "hello" }, url: "/blog/hello" });
    expect(routeForPage("pages/blog/[slug].json", { slug: "hello" }).urlPattern).toBe(
      "/blog/hello",
    );
  });
});
