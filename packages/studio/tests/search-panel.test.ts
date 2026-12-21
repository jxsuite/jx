/**
 * The Search panel (`src/panels/search-panel.ts`) and its document (`surfaces/panel-search.json`).
 *
 * The body is painted the way `panels/left-panel.ts` paints one, a `.panel-body` with `nothing` in
 * its `.panel-content`, because the mounting contract is about what lit does to that node. The
 * index is the real one over the mock platform, and a hit opens through the real `openFileInTab`.
 * Everything is addressed by `part`, and every paint is awaited.
 */
import { flush, installMockPlatform, resetStudioState } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { html, nothing, render } from "lit-html";
import type { TemplateResult } from "lit-html";
import { MARKDOWN_FORMAT, mockFormatAction } from "./format-fixture";
import { activeTab, closeAllTabs, workspace } from "../src/workspace/workspace";
import { setFormats } from "../src/format/format-host";
import { setActiveRegistry } from "../src/commands/active-registry";
import { createCommandRegistry } from "../src/commands/registry";
import { emptyContext, makeContext } from "../src/commands/context";
import { selectionCommands } from "../src/canvas/canvas-render";
import {
  mountSearchPanel,
  openHit,
  projectSearch,
  registerSearchCommands,
  registerSearchPanel,
  searchCommands,
  searchView,
  setSearchQuery,
} from "../src/panels/search-panel";
import { getPanel, resetPanels } from "../src/panels/panel-registry";
import { invalidateSearchIndex, searchIndex } from "../src/services/project-search";
import { resetNotifications } from "../src/services/notify";
import { setProjectState } from "../src/store";
import type { CommandRegistry } from "../src/commands/registry";
import type { InstalledMockPlatform } from "./harness";
import type { NavigatorPanelContext, NavigatorPanelDeps } from "../src/panels/panel-registry";
import type { SearchHit } from "../src/services/project-search";

const ABOUT = JSON.stringify({
  children: [
    { children: ["We love pricing tables"], tagName: "h1" },
    { $props: { heading: "Workbench" }, tagName: "section-header" },
    { children: ["Posted ${state.date}"], tagName: "p" },
  ],
  tagName: "main",
  title: "About pricing",
});

const FILES = {
  "content/posts/one.md": "---\ntitle: Pricing notes\n---\n\nSome words.\n",
  "pages/about.json": ABOUT,
  "pages/index.json": JSON.stringify({
    children: [{ children: ["Hello"], tagName: "p" }],
    tagName: "main",
  }),
} satisfies Record<string, string>;

let platform: InstalledMockPlatform;
let registry: CommandRegistry;
let root: HTMLElement;
const ran: string[] = [];

const frame = (content: TemplateResult | typeof nothing) =>
  html`<div class="panel-body">
    <header class="panel-header">Search</header>
    <div class="panel-content">${content}</div>
  </div>`;

function panelCtx(): NavigatorPanelContext {
  /* SAFETY: Search is `level: "project"` and never reads `deps`; every read throws by name. */
  return {
    deps: new Proxy(
      {},
      {
        get(_target, prop) {
          throw new Error(`the Search panel read deps.${String(prop)}`);
        },
      },
    ) as NavigatorPanelDeps,
    doc: null,
    rerender: () => {},
  };
}

function bodyOf(scope: HTMLElement): HTMLElement {
  const body = scope.querySelector(".panel-body");
  if (!(body instanceof HTMLElement)) {
    throw new TypeError("the frame drew no .panel-body");
  }
  return body;
}

async function paint(): Promise<HTMLElement> {
  render(frame(nothing), root);
  const host = bodyOf(root);
  mountSearchPanel(panelCtx(), host);
  await flush(6);
  return host;
}

/** Settle the index build and the paint it triggers. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await flush(4);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

const part = (host: HTMLElement, name: string): HTMLElement | null =>
  host.querySelector(`[part="${name}"]`);
const parts = (host: HTMLElement, name: string): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>(`[part="${name}"]`),
];
const text = (el: HTMLElement | null) => el?.textContent.replaceAll(/\s+/g, " ").trim() ?? null;

function type(host: HTMLElement, value: string): void {
  const field = part(host, "query");
  if (!field) {
    throw new TypeError("no query field");
  }
  Object.assign(field, { value });
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(el: HTMLElement | null): void {
  const target = el?.querySelector('[part="control"]') ?? el;
  target?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

beforeEach(() => {
  ran.length = 0;
  setFormats([MARKDOWN_FORMAT]);
  platform = installMockPlatform({ formatAction: mockFormatAction }, { ...FILES });
  resetStudioState({ projectDirs: ["pages", "content"], projectRoot: "/project" });
  workspace.projectRoot = "/project";
  invalidateSearchIndex();
  setSearchQuery("");
  resetNotifications();
  resetPanels();
  registry = createCommandRegistry({
    getContext: () => makeContext({ document: { open: true }, project: { open: true } }),
  });
  registry.registerAll([
    ...selectionCommands(),
    ...searchCommands(),
    {
      category: "Project",
      id: "project.open",
      level: "application",
      run: () => {
        ran.push("project.open");
      },
      title: "Open Project…",
    },
  ]);
  setActiveRegistry(registry);
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  closeAllTabs();
  setActiveRegistry(null);
  setProjectState(null);
  invalidateSearchIndex();
  workspace.projectRoot = null;
  setSearchQuery("");
  resetPanels();
  root.remove();
});

describe("the empty states", () => {
  test("no query says what Search is for", async () => {
    const host = await paint();
    const empty = part(host, "empty");
    expect(empty?.dataset["compact"]).toBe("true");
    expect(text(part(host, "empty-message"))).toBe(
      "Find words across every page, layout, component and content file in this project.",
    );
    expect(text(part(host, "empty-detail"))).toContain("including unsaved edits");
    expect(part(host, "query")).not.toBeNull();
  });

  test("no project says so and offers Open Project", async () => {
    workspace.projectRoot = null;
    const host = await paint();
    expect(text(part(host, "empty-message"))).toBe("Search a project's pages once one is open.");
    expect(part(host, "query")).toBeNull();
    press(part(host, "open-project"));
    await flush(4);
    expect(ran).toEqual(["project.open"]);
  });

  test("no matches is a result that names the query", async () => {
    const host = await paint();
    type(host, "zzz-nothing");
    await settle();
    expect(text(part(host, "summary"))).toBe('Nothing in this project matches "zzz-nothing".');
    expect(parts(host, "group")).toHaveLength(0);
  });
});

describe("results", () => {
  test("a query lists hits grouped by file, through the field and through the command", async () => {
    const host = await paint();
    type(host, "pricing");
    await settle();
    expect(searchView.query).toBe("pricing");
    expect(parts(host, "group").map((g) => g.dataset["file"])).toEqual([
      "content/posts/one.md",
      "pages/about.json",
    ]);
    expect(text(part(host, "summary"))).toBe("3 matches in 2 files.");
    expect(parts(host, "match").map((m) => m.textContent)).toEqual([
      "Pricing",
      "pricing",
      "pricing",
    ]);
    const about = parts(host, "group")[1]!;
    expect(text(about.querySelector('[part="file-count"]'))).toBe("2");
    expect(parts(about, "hit-detail").map((d) => d.textContent)).toEqual(["h1", "title"]);

    await registry.run("search.setQuery", { query: "workbench" });
    await settle();
    expect(text(part(host, "summary"))).toBe("1 match in 1 file.");
    expect(text(part(host, "hit-detail"))).toBe("section-header · heading");

    // An expression is not text, though the literal text around it is.
    await registry.run("search.setQuery", { query: "state" });
    await settle();
    expect(text(part(host, "summary"))).toContain("Nothing in this project matches");
    await registry.run("search.setQuery", { query: "posted" });
    await settle();
    expect(text(part(host, "summary"))).toBe("1 match in 1 file.");
  });

  test("snippets are cut around the match", async () => {
    const long = `${"a".repeat(60)} needle ${"b".repeat(60)}`;
    platform.state.files.set("pages/long.json", JSON.stringify({ children: [long], tagName: "p" }));
    const host = await paint();
    type(host, "needle");
    await settle();
    expect(part(host, "before")?.textContent).toBe(`…${"a".repeat(39)} `);
    expect(part(host, "after")?.textContent).toBe(` ${"b".repeat(39)}…`);
  });

  test("the summary reports progress while reading, the cap, and what could not be read", async () => {
    const many = Array.from({ length: 520 }, (_, i) => `row ${i}`);
    platform.state.files.set("pages/many.json", JSON.stringify({ children: many, tagName: "div" }));
    platform.state.files.set("pages/bad.json", "{ nope");
    const release = Promise.withResolvers();
    const { readFile } = platform.platform;
    platform.platform.readFile = async (path) => {
      await release.promise;
      return readFile(path);
    };
    const host = await paint();
    type(host, "row");
    await flush(6);
    expect(searchIndex.status).toBe("reading");
    expect(text(part(host, "progress"))).toBe("Reading 0 of 5 files…");
    release.resolve();
    await settle();
    expect(part(host, "progress")).toBeNull();
    expect(text(part(host, "summary"))).toBe(
      "First 500 of 520 matches in 1 file. Could not search 1 path: pages/bad.json.",
    );
    expect(parts(host, "hit")).toHaveLength(500);
  });

  test("projectSearch is idle with no query and with no project", () => {
    expect(projectSearch()).toMatchObject({ hasProject: true, view: "idle" });
    workspace.projectRoot = null;
    setSearchQuery("x");
    expect(projectSearch()).toMatchObject({ hasProject: false, view: "idle" });
  });
});

describe("activating a row", () => {
  test("a hit opens its file as a preview and selects its element", async () => {
    const host = await paint();
    type(host, "workbench");
    await settle();
    press(part(host, "hit"));
    await settle();
    const tab = activeTab.value;
    expect(tab?.documentPath).toBe("pages/about.json");
    expect(tab?.preview).toBe(true);
    expect(tab?.session.selection).toEqual([["children", 1]]);
  });

  test("a file row opens the file and selects nothing", async () => {
    const host = await paint();
    type(host, "hello");
    await settle();
    press(part(host, "file"));
    await settle();
    expect(activeTab.value?.documentPath).toBe("pages/index.json");
    expect(activeTab.value?.session.selection).toEqual([]);
  });

  test("a page hit selects nothing", async () => {
    const host = await paint();
    type(host, "About pricing");
    await settle();
    const hits = parts(host, "hit");
    expect(hits).toHaveLength(1);
    press(hits[0] ?? null);
    await settle();
    expect(activeTab.value?.documentPath).toBe("pages/about.json");
    expect(activeTab.value?.session.selection).toEqual([]);
  });

  test("a stale hit selects nothing and re-reads its file", async () => {
    const host = await paint();
    type(host, "workbench");
    await settle();
    const hit = projectSearch().groups[0]?.hits[0];
    expect(hit).toBeDefined();
    // The file changed on disk after the entries were read: the path addresses nothing now.
    platform.state.files.set("pages/about.json", JSON.stringify({ children: [], tagName: "main" }));
    const stale: SearchHit = {
      end: 8,
      field: "heading",
      file: "pages/about.json",
      kind: "prop",
      label: "section-header",
      path: ["children", 1],
      start: 0,
      text: "Workbench",
    };
    await openHit(stale);
    expect(activeTab.value?.session.selection).toEqual([]);
    expect(searchIndex.status).toBe("stale");
  });

  test("an unreadable file leaves nothing selected", async () => {
    await openHit({
      end: 1,
      field: "text",
      file: "pages/missing.json",
      kind: "text",
      label: "",
      path: ["children", 0],
      start: 0,
      text: "x",
    });
    expect(activeTab.value).toBeNull();
  });

  test("a row whose hit is gone from the projection does nothing", async () => {
    const host = await paint();
    type(host, "workbench");
    await settle();
    const row = part(host, "hit");
    setSearchQuery("hello");
    await settle();
    press(row);
    await settle();
    expect(activeTab.value?.documentPath).not.toBe("pages/about.json");
  });
});

describe("search.setQuery", () => {
  test("is a project-level setter: omitting clears, twice leaves one state, refused with no project", async () => {
    const [command] = searchCommands();
    expect(command).toMatchObject({ id: "search.setQuery", level: "project", menus: ["never"] });
    expect(command?.aiTool).toBeUndefined();
    const fresh = createCommandRegistry({ getContext: () => emptyContext() });
    registerSearchCommands(fresh);
    expect(fresh.list().map((c) => c.id)).toEqual(["search.setQuery"]);
    await registry.run("search.setQuery", { query: "a" });
    await registry.run("search.setQuery", { query: "a" });
    expect(searchView.query).toBe("a");
    // An omitted query clears; the record's argument coercion refuses an explicit empty string.
    await registry.run("search.setQuery", {});
    expect(searchView.query).toBe("");
    expect(() => registry.run("search.setQuery", { query: "" })).toThrow(/non-empty string/);
    expect(command?.when?.(emptyContext())).toBe(false);
    expect(command?.when?.(makeContext({ project: { open: true } }))).toBe(true);
  });
});

describe("mounting", () => {
  test("registers rail-less, with no `when`", () => {
    registerSearchPanel();
    const panel = getPanel("search");
    expect(panel).toMatchObject({
      dock: "navigator",
      icon: "magnifying-glass",
      level: "project",
      rail: false,
    });
    expect(panel?.when).toBeUndefined();
    panel?.afterRender?.(
      panelCtx(),
      (() => {
        render(frame(nothing), root);
        return bodyOf(root);
      })(),
    );
  });

  test("a repaint leaves the document standing, and a new container replaces it", async () => {
    const host = await paint();
    const first = part(host, "query");
    expect(first).not.toBeNull();
    await paint();
    expect(part(host, "query")).toBe(first);

    const other = document.createElement("div");
    document.body.append(other);
    render(frame(nothing), other);
    mountSearchPanel(panelCtx(), bodyOf(other));
    await flush(6);
    expect(part(host, "query")).toBeNull();
    expect(part(other, "query")).not.toBeNull();
    other.remove();
  });

  test("switching panels takes the document down, and a later update stops the effect", async () => {
    const host = await paint();
    // Another panel is painted over this one: lit clears the content box.
    render(frame(html`<p>Elsewhere</p>`), root);
    expect(part(root, "query")).toBeNull();
    setSearchQuery("pricing");
    await settle();
    // The effect found a disconnected handle and stopped, so nothing was drawn or read.
    expect(part(root, "query")).toBeNull();
    expect(searchIndex.status).toBe("cold");
    // A fresh mount stands again.
    const fresh = document.createElement("div");
    document.body.append(fresh);
    render(frame(nothing), fresh);
    mountSearchPanel(panelCtx(), bodyOf(fresh));
    await settle();
    expect(part(fresh, "query")).not.toBeNull();
    expect(host.isConnected).toBe(true);
    fresh.remove();
  });

  test("a mount taken down while its document is in flight disposes it", async () => {
    render(frame(nothing), root);
    const host = bodyOf(root);
    mountSearchPanel(panelCtx(), host);
    // Replaced before the first mount settles.
    const other = document.createElement("div");
    document.body.append(other);
    render(frame(nothing), other);
    mountSearchPanel(panelCtx(), bodyOf(other));
    await flush(8);
    expect(part(host, "query")).toBeNull();
    expect(part(other, "query")).not.toBeNull();
    other.remove();
  });
});
