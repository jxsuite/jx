/**
 * `openInBrowserTarget` and `openInBrowserBlocked`: the one resolution behind Open in Browser's
 * gate, its reason and its run (studio.md §10.1).
 */
import { installMockPlatform } from "./harness";
import { beforeEach, describe, expect, test } from "bun:test";
import type { ProjectConfig } from "@jxsuite/schema/types";
import type { TrailingSlash } from "@jxsuite/site/routes";
import type { StudioPlatform } from "../src/types";
import type { Tab } from "../src/tabs/tab";
import { openInBrowserBlocked, openInBrowserTarget } from "../src/preview/browser-target";
import { setProjectState } from "../src/state";
import { closeAllTabs, openTab } from "../src/workspace/workspace";

const PREVIEW_HOST = "http://127.0.0.1:4321";
const MODES = ["edit", "design", "source", "stylebook"];

/** A registered platform carrying only the members given; the resolution reads their presence. */
const withMembers = (members: Partial<StudioPlatform>): StudioPlatform =>
  installMockPlatform(members).platform;
const unused = () => Promise.reject(new Error("unused"));
const previewing = () => withMembers({ previewSite: unused });
const building = () => withMembers({ buildSite: unused });
const neither = () => withMembers({});

function openProject(isSiteProject: boolean, trailingSlash?: TrailingSlash) {
  const projectConfig: ProjectConfig = trailingSlash ? { build: { trailingSlash } } : {};
  setProjectState({
    dirs: new Map(),
    expanded: new Set(),
    isSiteProject,
    name: "acme",
    projectConfig,
    projectRoot: "/acme",
    searchQuery: "",
    selectedPath: null,
  });
}
const openSiteProject = (trailingSlash?: TrailingSlash) => openProject(true, trailingSlash);

function pageTab(documentPath: string): Tab {
  closeAllTabs();
  return openTab({
    capabilities: { modes: MODES },
    // Two props, so a component's test values have entries to be set on.
    document: { children: [], state: { count: 0, heading: "" }, tagName: "div" },
    documentPath,
    id: "page-tab",
  });
}

/** Resolve against a backend that previews, the case every route and harness address is for. */
const target = (tab: Tab | null) => openInBrowserTarget(tab, previewing());

beforeEach(() => {
  closeAllTabs();
  setProjectState(null);
  installMockPlatform();
});

describe("openInBrowserTarget", () => {
  /* These asserted the compiler's OUTPUT PATH — `/dist/blog/hello/index.html` — and passed against
     a URL no reader could use. A built page's own markup is root-absolute (`/components/demo.css`,
     a link to `/basics/counter`), so from a `/dist/…` URL the assets 404 against the server root
     and the first link leaves the site: measured on the running dev server as page 200, CSS 404,
     link 404. The answer is the page's ROUTE now — the one it will have when published, and the
     one its own links already point at. The PREVIEW_HOST is the backend's to report, because the built
     site is served on a port of its own. */
  test("a page resolves to the route it will be published at", () => {
    openSiteProject();
    expect(target(pageTab("pages/blog/hello.md"))).toEqual({
      path: "/blog/hello/",
    });
  });

  test("the root page is the site root", () => {
    openSiteProject();
    expect(target(pageTab("./pages/index.md"))).toEqual({ path: "/" });
  });

  test("trailingSlash: never drops the slash, as the published URL does", () => {
    openSiteProject("never");
    expect(target(pageTab("pages/about.json"))).toEqual({ path: "/about" });
  });

  test("a dynamic route waits for its params, then resolves the chosen page", () => {
    openSiteProject();
    const tab = pageTab("pages/blog/[slug].json");
    expect(target(tab)).toEqual({
      reason: "a value for :slug, picked in the pane context bar's resolving-with popover",
    });
    tab.session.ui.previewParams = { slug: "getting started" };
    expect(target(tab)).toEqual({ path: "/blog/getting%20started/" });
  });
});

describe("openInBrowserTarget — a component or a layout on its own", () => {
  test("a component resolves to its harness address, with no query when it has no test values", () => {
    openSiteProject();
    expect(target(pageTab("./components/site-card.json"))).toEqual({
      harness: { documentPath: "components/site-card.json", dropped: false, kind: "component" },
      path: "/__jx_live__/harness/components/site-card.json",
    });
  });

  test("its test values (the state values set on its props) travel in the address, as JSON", () => {
    openSiteProject();
    const tab = pageTab("components/site-card.json");
    tab.session.ui.stateValues = { count: 3, heading: "Hi & <bye>" };
    const resolved = target(tab);
    if (!("path" in resolved)) {
      throw new Error("a component must resolve to an address");
    }
    const url = new URL(resolved.path, PREVIEW_HOST);
    expect(url.pathname).toBe("/__jx_live__/harness/components/site-card.json");
    expect(JSON.parse(url.searchParams.get("props")!)).toEqual({
      count: 3,
      heading: "Hi & <bye>",
    });
  });

  test("an empty set of test values adds no query, and a value set on no prop is left out", () => {
    openSiteProject();
    const tab = pageTab("components/site-card.json");
    tab.session.ui.stateValues = {};
    expect(target(tab)).toMatchObject({
      path: "/__jx_live__/harness/components/site-card.json",
    });
    // A value left behind by an entry since deleted names no prop, so it goes nowhere.
    tab.session.ui.stateValues = { gone: 1 };
    expect(target(tab)).toMatchObject({
      path: "/__jx_live__/harness/components/site-card.json",
    });
  });

  test("a value left on a prop that became a request or a server entry is not sent, as the canvas does not draw it", () => {
    openSiteProject();
    const tab = pageTab("components/site-card.json");
    tab.doc.document.state = {
      items: { $src: "/api/items.json", default: [] },
      live: { default: "", timing: "server", type: "string" },
      plain: { default: "", type: "string" },
    };
    // Each was set while its entry was plain; the first two were then turned into something else.
    tab.session.ui.stateValues = { items: [1], live: "set", plain: "set" };
    const resolved = target(tab);
    if (!("path" in resolved)) {
      throw new Error("a component must resolve to an address");
    }
    const url = new URL(resolved.path, PREVIEW_HOST);
    expect(JSON.parse(url.searchParams.get("props")!)).toEqual({ plain: "set" });
  });

  test("a path segment is encoded, so a file name cannot become a query or a fragment", () => {
    openSiteProject();
    expect(target(pageTab("components/ui/a b?#.json"))).toMatchObject({
      path: "/__jx_live__/harness/components/ui/a%20b%3F%23.json",
    });
  });

  test("values too large for an address are left out, and the target says so", () => {
    openSiteProject();
    const tab = pageTab("components/site-card.json");
    tab.session.ui.stateValues = { heading: "x".repeat(9000) };
    expect(target(tab)).toEqual({
      harness: { documentPath: "components/site-card.json", dropped: true, kind: "component" },
      path: "/__jx_live__/harness/components/site-card.json",
    });
  });

  test("a layout resolves to its harness address and never carries test values", () => {
    openSiteProject();
    const tab = pageTab("layouts/base.json");
    tab.session.ui.stateValues = { heading: "ignored" };
    expect(target(tab)).toEqual({
      harness: { documentPath: "layouts/base.json", dropped: false, kind: "layout" },
      path: "/__jx_live__/harness/layouts/base.json",
    });
  });
});

describe("openInBrowserTarget — what blocks it", () => {
  test("a backend with only buildSite resolves a page", () => {
    openSiteProject();
    expect(openInBrowserTarget(pageTab("pages/index.md"), building())).toEqual({ path: "/" });
  });

  test("the first condition that holds is the reason", () => {
    // Every row is set up so the rows after it hold too.
    openProject(false);
    expect(openInBrowserTarget(pageTab("components/Card.json"), neither())).toEqual({
      reason: "a site project",
    });
    openSiteProject();
    expect(openInBrowserTarget(pageTab("components/Card.json"), neither())).toEqual({
      reason: "a backend that can preview the site",
    });
    expect(openInBrowserTarget(null, previewing())).toEqual({ reason: "an open page" });
    const unsaved = pageTab("pages/index.md");
    unsaved.documentPath = null;
    expect(openInBrowserTarget(unsaved, previewing())).toEqual({ reason: "an open page" });
    expect(openInBrowserTarget(pageTab("data/facts.json"), previewing())).toEqual({
      reason: "a page, a component or a layout, which data/facts.json is none of",
    });
    expect(openInBrowserTarget(pageTab("components/Card.json"), building())).toEqual({
      reason: "a backend that can run a component on its own",
    });
    expect(openInBrowserTarget(pageTab("layouts/base.json"), building())).toEqual({
      reason: "a backend that can run a component on its own",
    });
    expect(openInBrowserTarget(pageTab("pages/docs/[...rest].json"), previewing())).toEqual({
      reason: "a route that names one page, which a catch-all route does not",
    });
    expect(openInBrowserTarget(pageTab("pages/[a]/[b].json"), previewing())).toEqual({
      reason: "a value for :a, :b, picked in the pane context bar's resolving-with popover",
    });
  });

  test("every reason reads after requires", () => {
    openProject(false);
    const reasons: string[] = [];
    const collect = (tab: Tab | null, platform: StudioPlatform) => {
      const result = openInBrowserTarget(tab, platform);
      if ("reason" in result) {
        reasons.push(result.reason);
      }
    };
    collect(pageTab("pages/index.md"), previewing());
    openSiteProject();
    collect(pageTab("pages/index.md"), neither());
    collect(null, previewing());
    collect(pageTab("data/facts.json"), previewing());
    collect(pageTab("components/Card.json"), building());
    collect(pageTab("pages/[...rest].json"), previewing());
    collect(pageTab("pages/[slug].json"), previewing());
    expect(reasons).toHaveLength(7);
    for (const reason of reasons) {
      expect(reason).toMatch(/^[a-z]/);
      expect(reason.endsWith(".")).toBe(false);
    }
  });

  test("a null platform is a backend that cannot preview", () => {
    openSiteProject();
    expect(openInBrowserTarget(pageTab("pages/index.md"), null)).toEqual({
      reason: "a backend that can preview the site",
    });
  });
});

describe("openInBrowserBlocked", () => {
  test("reads the active tab and the registered platform", () => {
    openSiteProject();
    installMockPlatform({ previewSite: () => Promise.reject(new Error("unused")) });
    pageTab("pages/index.md");
    expect(openInBrowserBlocked()).toBeNull();
    closeAllTabs();
    expect(openInBrowserBlocked()).toBe("an open page");
  });

  test("with no platform registered it is a backend that cannot preview", () => {
    openSiteProject();
    pageTab("pages/index.md");
    const saved = globalThis.__jxPlatform;
    globalThis.__jxPlatform = undefined;
    try {
      expect(openInBrowserBlocked()).toBe("a backend that can preview the site");
    } finally {
      globalThis.__jxPlatform = saved;
    }
  });
});
