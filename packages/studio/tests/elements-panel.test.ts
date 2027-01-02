/**
 * The Insert panel — `src/panels/elements-panel.ts` and the surface it mounts,
 * `src/surfaces/panel-elements.{json,ts}`: the Elements and Components tabs, the category accordion
 * with its named cards, the filter, insertion by click, and the components (npm enablement via
 * `$elements`, instances built with `$props`).
 *
 * Everything is addressed by `part` and by `data-section` / `data-block-tag` /
 * `data-component-tag`, because the panel is a document now: `renderElementsTemplate` is gone, the
 * accordion is the kit's and the filter field is a `jx-textfield`. `panels/dnd.ts` addresses the
 * card parts (`components-section`, `element-card-preview`) to hang a drag on a card and fill its
 * preview, so a conversion that quietly dropped them would take drag-and-drop with it and no other
 * test would notice.
 *
 * The mount is asynchronous — the kit has to be defined before a document can render — so every
 * setup awaits it.
 */
import { flush, installMockPlatform, resetStudioState, resetWorkspaceWithTab } from "./harness";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { undo } from "../src/tabs/transact";
import { mountElementsPanel } from "../src/panels/elements-panel";
import { mountElementsSurface } from "../src/surfaces/panel-elements";
import { loadComponentRegistry } from "../src/files/components";
import { activeTab, closeAllTabs } from "../src/workspace/workspace";
import { view } from "../src/view";
import { toRaw } from "../src/reactivity";
import type { ComponentEntry } from "../src/files/components";
import type { ElementsActions, ElementsValues } from "../src/surfaces/panel-elements";
import type { NavigatorPanelContext, NavigatorPanelDeps } from "../src/panels/panel-registry";
import type { StudioPlatform } from "../src/types";
import { isJsonObject, isString } from "@jxsuite/schema/guards";
import type { JxMutableNode } from "@jxsuite/schema/types";
import webdata from "../data/webdata.json";

/** The part of the bundled `data/webdata.json` the palette reads: category key to its blocks. */
interface WebdataFixture {
  elements: Record<string, { tag: string }[]>;
}

/**
 * The `NavigatorPanelDeps` members the Insert panel reads. The rest belong to other panels, and
 * `webdata` is narrowed to the one key the palette builds from.
 */
type InsertPanelDeps = Pick<
  NavigatorPanelDeps,
  "defaultDef" | "registerComponentsDnD" | "registerElementsDnD"
> & { webdata: WebdataFixture };

/* Declared out of alphabetical order on purpose, so drawing them in declared order is observable. */
const WEBDATA: WebdataFixture = {
  elements: {
    text: [{ tag: "h1" }, { tag: "p" }],
    media: [{ tag: "img" }],
    inline: [{ tag: "strong" }],
  },
};

function defaultDef(tag: string): JxMutableNode {
  return { tagName: tag, textContent: `New ${tag}` };
}

let host: HTMLElement;
let deps: InsertPanelDeps;
/** How many times the panel has (re)registered each drag, counted by the deps above. */
const drags = { components: 0, elements: 0 };

/** The Navigator's context for the Insert panel, carrying only the deps that panel reads. */
function panelContext(insertDeps: InsertPanelDeps): NavigatorPanelContext {
  /* SAFETY: mountElementsPanel reads only `webdata.elements`, `defaultDef`, `registerElementsDnD`
     and `registerComponentsDnD` off its deps (elements-panel.ts's panelValues, afterRender and
     insert action); every other NavigatorPanelDeps member serves another panel and is never read
     here. `webdata` keeps the bundled file's `elements` shape, category name to `{ tag }[]`. */
  const full = insertDeps as NavigatorPanelDeps;
  return { deps: full, doc: null, rerender: () => {} };
}

/** The element `selector` names inside the panel host, which the test is about to click or read. */
function hostElement(selector: string, root: ParentNode = host): HTMLElement {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) {
    throw new TypeError(`no element matching ${selector}`);
  }
  return el;
}

/** The `data-*` value `key` of every element `selector` matches in the host, in document order. */
function dataValues(selector: string, key: string): (string | undefined)[] {
  return [...host.querySelectorAll(selector)].map((el) =>
    el instanceof HTMLElement ? el.dataset[key] : undefined,
  );
}

/** The node children of the active document (or of one of its nodes), which must be an array. */
function childrenOf(node: JxMutableNode | undefined): (JxMutableNode | string)[] {
  const children = node?.children;
  if (!Array.isArray(children)) {
    throw new TypeError("expected an array of children");
  }
  return children;
}

/** The element child at `index`, which must be a node rather than a text string. */
function childAt(node: JxMutableNode | undefined, index: number): JxMutableNode {
  const child = childrenOf(node)[index];
  if (child === undefined || isString(child)) {
    throw new Error(`child ${index} is not an element node`);
  }
  return child;
}

/** A repeater's template, which must be a node. */
function templateOf(repeater: JxMutableNode): JxMutableNode {
  const template = repeater.map;
  if (!isJsonObject(template)) {
    throw new TypeError("expected a repeater template");
  }
  return template;
}

/** The panel host the Navigator paints: a `.panel-body` with the `.panel-content` lit owns in it. */
function makeHost(): HTMLElement {
  const body = document.createElement("div");
  body.className = "panel-body";
  const content = document.createElement("div");
  content.className = "panel-content";
  body.append(content);
  document.body.append(body);
  return body;
}

/** A projection with nothing in it — enough to mount the surface on its own. */
function blankValues(): ElementsValues {
  return {
    categories: [],
    componentSections: [],
    componentsEmpty: "empty",
    elementsEmpty: "empty",
    filter: "",
    filterLabel: "Filter elements",
    otherMatches: "",
    tab: "elements",
  };
}

/** The surface mounted on its own answers to nobody: none of these is expected to run. */
const NO_ACTIONS: ElementsActions = {
  clearFilter: () => {},
  insertComponent: () => {},
  insertElement: () => {},
  selectTab: () => {},
  setFilter: () => {},
  setSectionOpen: () => {},
  showOtherTab: () => {},
};

/** Mount the panel into a fresh host and let the document render. */
async function renderElements(data: WebdataFixture = WEBDATA): Promise<HTMLElement> {
  host = makeHost();
  drags.components = 0;
  drags.elements = 0;
  deps = {
    defaultDef,
    registerComponentsDnD: () => {
      drags.components += 1;
    },
    registerElementsDnD: () => {
      drags.elements += 1;
    },
    webdata: data,
  };
  mountElementsPanel(panelContext(deps), host);
  await flush();
  await flush();
  return host;
}

async function seedRegistry(entries: ComponentEntry[]) {
  /* SAFETY: the registry keeps this answer as `ComponentEntry[]`, and the npm entries here mirror
     the server's real npm discovery (server studio-api.ts), which sends `package`/`modulePath`
     with no string `path` — a shape `ComponentMeta` cannot express but the registry reads. */
  const discoverComponents = (async () => entries) as StudioPlatform["discoverComponents"];
  installMockPlatform({ discoverComponents });
  await loadComponentRegistry();
}

/** The section keyed `key`, as the kit's accordion item. */
function section(key: string): HTMLElement & { open: boolean; label: string } {
  const el = host.querySelector(`[data-section="${key}"]`);
  if (!el) {
    throw new Error(`no "${key}" section in the palette`);
  }
  /* SAFETY: every `[data-section]` node is a `jx-accordion-item` (surfaces/panel-elements.json),
     and that component declares `open` and `label` as state exposed as properties
     (ui/components/jx-accordion-item.json). */
  return el as HTMLElement & { open: boolean; label: string };
}

/** Every section key in the palette, in the order the accordion draws them. */
function sectionNames(): (string | undefined)[] {
  return dataValues("[data-section]", "section");
}

/** The filter field's own control — a native input, drawn by `jx-textfield`. */
function filterInput(): HTMLInputElement {
  const el = host.querySelector('[part="filter"] [part="input"]');
  if (!(el instanceof HTMLInputElement)) {
    throw new TypeError("no control in the palette's filter field");
  }
  return el;
}

/** Type into the filter, the way a reader does: the control's value, then `input`. */
async function typeFilter(text: string): Promise<void> {
  const input = filterInput();
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}

/** Open or close a section through the kit's own `toggle`, the way the platform announces one. */
async function toggleSection(key: string, open: boolean): Promise<void> {
  const item = section(key);
  const details = item.querySelector("details");
  if (details) {
    details.open = open;
    details.dispatchEvent(new Event("toggle"));
  } else {
    item.dispatchEvent(new CustomEvent("toggle", { bubbles: true, detail: open }));
  }
  await flush();
}

/** The tab panel showing `tab`'s cards. */
function tabPanel(tab: string): HTMLElement & { active: boolean } {
  /* SAFETY: every `[part="panel"]` node is a `jx-tab-panel` (surfaces/panel-elements.json), whose
     `active` is a boolean state exposed as a property (ui/components/jx-tab-panel.json). */
  return hostElement(`[part="panel"][data-tab="${tab}"]`) as HTMLElement & { active: boolean };
}

/** Activate a tab the way a pointer does: the tab dispatches `select`, the strip answers `change`. */
async function clickTab(tab: string): Promise<void> {
  hostElement(`[part="tab"][data-tab="${tab}"]`).dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
  await flush();
}

beforeEach(async () => {
  document.body.innerHTML = "";
  view.elementsFilter = "";
  view.elementsOpen = new Map();
  view.insertTab = "elements";
  resetStudioState();
  resetWorkspaceWithTab({ children: [], tagName: "div" });
  await seedRegistry([]);
});

afterEach(() => {
  closeAllTabs();
  document.body.innerHTML = "";
});

describe("Insert panel — tabs", () => {
  test("Elements is the first tab and shows by default", async () => {
    await renderElements();
    expect(dataValues('[part="tab"]', "tab")).toEqual(["elements", "components"]);
    expect(tabPanel("elements").active).toBe(true);
    expect(tabPanel("components").active).toBe(false);
  });

  test("choosing Components swaps the panel and what the filter is named", async () => {
    await renderElements();
    await clickTab("components");
    expect(view.insertTab).toBe("components");
    expect(tabPanel("components").active).toBe(true);
    expect(tabPanel("elements").active).toBe(false);
    expect(filterInput().placeholder).toBe("Filter components…");
    await clickTab("elements");
    expect(view.insertTab).toBe("elements");
    expect(filterInput().placeholder).toBe("Filter elements…");
  });

  test("the tab survives a remount, as a panel switch would cause", async () => {
    view.insertTab = "components";
    await renderElements();
    expect(tabPanel("components").active).toBe(true);
  });
});

describe("Insert panel — categories and filter", () => {
  test("sections follow the order the element data declares, not the alphabet", async () => {
    await renderElements();
    expect(sectionNames()).toEqual(["text", "media", "inline"]);
    expect(dataValues('[part="element-card"][data-block-tag]', "blockTag")).toEqual([
      "h1",
      "p",
      "img",
      "strong",
    ]);
    expect(tabPanel("elements").querySelector('[part="empty"]')).toBeNull();
  });

  test("a section and a card are named in words, with the tag beside the card's name", async () => {
    await renderElements();
    expect(section("text").label).toBe("Text");
    const card = hostElement('[data-block-tag="p"]');
    expect(card.querySelector('[part="element-name"]')?.textContent).toBe("Paragraph");
    expect(card.querySelector('[part="element-tag"]')?.textContent).toBe("<p>");
    expect(card.getAttribute("title")).toBe("A block of body text.");
  });

  test("an element card's preview is left empty for dnd.ts to fill", async () => {
    await renderElements();
    const preview = host.querySelector('[data-block-tag="p"] [part="element-card-preview"]');
    expect(preview).not.toBeNull();
    expect(preview!.firstChild).toBeNull();
  });

  test("the palette writes no class, and its cards are styled by the document", async () => {
    await renderElements();
    expect(host.querySelector('[part="palette"]')).not.toBeNull();
    expect(host.querySelectorAll('[part="palette"][class], [part="palette"] [class]').length).toBe(
      0,
    );
    const panels = readFileSync(join(import.meta.dir, "../styles/panels.css"), "utf8");
    expect(panels).not.toContain("element-card");
    expect(panels).not.toContain("components-section");
  });

  test("the committed element data is drawn whole, in its order, with Advanced last and each tag once", async () => {
    view.elementsFilter = "";
    await renderElements(webdata);
    const keys = Object.keys(webdata.elements);
    expect(sectionNames()).toEqual(keys);
    expect(keys.at(-1)).toBe("advanced");
    expect(keys.slice(0, 4)).toEqual(["text", "lists", "media", "layout"]);
    const tags = dataValues('[part="element-card"][data-block-tag]', "blockTag");
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags.length).toBe(Object.values(webdata.elements).flat().length);
  });

  test("no document-level or head-only element is offered", async () => {
    await renderElements(webdata);
    const tags = dataValues('[part="element-card"][data-block-tag]', "blockTag");
    for (const tag of [
      "html",
      "head",
      "body",
      "base",
      "link",
      "meta",
      "title",
      "script",
      "style",
    ]) {
      expect(tags).not.toContain(tag);
    }
  });

  test("a filter set before the mount hides non-matching elements and empty categories", async () => {
    view.elementsFilter = "h1";
    await renderElements();
    expect(sectionNames()).toEqual(["text"]);
    expect(host.querySelectorAll('[part="element-card"][data-block-tag]').length).toBe(1);
  });

  test("the filter matches a card's name as well as its tag", async () => {
    await renderElements();
    await typeFilter("image");
    expect(dataValues('[part="element-card"][data-block-tag]', "blockTag")).toEqual(["img"]);
    await typeFilter("para");
    expect(dataValues('[part="element-card"][data-block-tag]', "blockTag")).toEqual(["p"]);
  });

  test("typing in the filter narrows the palette without a repaint", async () => {
    await renderElements();
    await typeFilter("IMG");
    expect(view.elementsFilter).toBe("IMG");
    expect(sectionNames()).toEqual(["media"]);
    // The echo: the field keeps what was typed, case and all — the scope is never a normalised
    // Copy of it, which is what would put the caret back mid-word.
    expect(filterInput().value).toBe("IMG");
  });

  test("clearing the filter brings the whole palette back", async () => {
    await renderElements();
    await typeFilter("img");
    expect(sectionNames()).toEqual(["media"]);
    await typeFilter("");
    expect(sectionNames()).toEqual(["text", "media", "inline"]);
  });

  test("inline formatting starts closed and the everyday categories open", async () => {
    await renderElements();
    expect(section("text").open).toBe(true);
    expect(section("media").open).toBe(true);
    expect(section("inline").open).toBe(false);
  });

  test("a filter opens a category that starts closed, so its matches are seen", async () => {
    await renderElements();
    await typeFilter("strong");
    expect(section("inline").open).toBe(true);
  });

  test("a section the reader closed stays closed, the filter notwithstanding", async () => {
    view.elementsOpen.set("text", false);
    view.elementsFilter = "h1";
    await renderElements();
    expect(section("text").open).toBe(false);
  });

  test("toggling a section records the disclosure both ways", async () => {
    await renderElements();
    await toggleSection("media", false);
    expect(view.elementsOpen.get("media")).toBe(false);
    await toggleSection("media", true);
    expect(view.elementsOpen.get("media")).toBe(true);
  });
});

describe("Insert panel — element insertion", () => {
  test("clicking a card inserts the default def at the selection", async () => {
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    const children = childrenOf(activeTab.value?.doc.document);
    expect(children.length).toBe(1);
    expect(children[0]).toEqual({ tagName: "h1", textContent: "New h1" });
    expect(activeTab.value?.doc.document.$elements).toBeUndefined();
  });

  test("Enter and Space on a focused card insert it, and the key goes no further", async () => {
    await renderElements();
    const card = hostElement('[data-block-tag="h1"]');
    expect(card.getAttribute("role")).toBe("button");
    expect(card.getAttribute("tabindex")).toBe("0");
    expect(card.getAttribute("aria-label")).toBe("Heading 1, <h1>");
    // The specimen inside is a picture: nothing in it may take focus or be read out.
    expect(card.querySelector('[part="element-card-preview"]')?.hasAttribute("inert")).toBe(true);
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(event.key);
    document.addEventListener("keydown", listen);
    for (const key of ["Enter", " ", "a"]) {
      card.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
    }
    // A held Space inserts once, as a button would.
    const held = { bubbles: true, cancelable: true, key: " ", repeat: true };
    card.dispatchEvent(new KeyboardEvent("keydown", held));
    document.removeEventListener("keydown", listen);
    expect(childrenOf(activeTab.value?.doc.document).length).toBe(2);
    expect(heard).toEqual(["a"]);
  });

  test("inserts into the selected parent node", async () => {
    resetWorkspaceWithTab({
      children: [{ children: [{ tagName: "p", textContent: "x" }], tagName: "section" }],
      tagName: "div",
    });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    const parent = childAt(activeTab.value?.doc.document, 0);
    expect(childrenOf(parent).length).toBe(2);
    expect(childAt(parent, 1).tagName).toBe("img");
  });

  test("a clicked element that holds no block is selected, under the selected parent", async () => {
    resetWorkspaceWithTab({ children: [{ children: [], tagName: "section" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    expect(toRaw(activeTab.value!.session.selection)).toEqual([["children", 0, "children", 0]]);
    hostElement('[data-block-tag="img"]').click();
    expect(toRaw(activeTab.value!.session.selection)).toEqual([["children", 0, "children", 1]]);
  });

  test("a clicked container is left unselected, so the next card lands after it", async () => {
    await renderElements({ elements: { text: [{ tag: "div" }, { tag: "h1" }] } });
    hostElement('[data-block-tag="div"]').click();
    expect(toRaw(activeTab.value!.session.selection)).toEqual([]);
    hostElement('[data-block-tag="h1"]').click();
    const root = childrenOf(activeTab.value?.doc.document);
    expect(root.map((c) => (isString(c) ? "" : c.tagName))).toEqual(["div", "h1"]);
  });

  test("a block clicked in with a paragraph selected lands after it, not inside the sentence", async () => {
    resetWorkspaceWithTab({
      children: [
        { children: ["Hi ", { tagName: "em", textContent: "there" }], tagName: "p" },
        { tagName: "p", textContent: "after" },
      ],
      tagName: "div",
    });
    activeTab.value!.session.selection = [["children", 0, "children", 1]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    const root = activeTab.value?.doc.document;
    expect(childrenOf(root).length).toBe(3);
    expect(childAt(root, 1).tagName).toBe("img");
    expect(childrenOf(childAt(root, 0)).length).toBe(2);
  });

  test("text-level content clicked in with a paragraph selected joins the sentence", async () => {
    resetWorkspaceWithTab({ children: [{ children: ["Hi"], tagName: "p" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="strong"]').click();
    expect(childAt(childAt(activeTab.value?.doc.document, 0), 1).tagName).toBe("strong");
  });

  test("an element clicked in with a void element selected lands after it", async () => {
    resetWorkspaceWithTab({ children: [{ tagName: "img" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    expect(childAt(activeTab.value?.doc.document, 1).tagName).toBe("h1");
    expect(childAt(activeTab.value?.doc.document, 0).children).toBeUndefined();
  });

  const list = (template: JxMutableNode): JxMutableNode => ({
    children: [{ $prototype: "Array", items: { $ref: "#/state/items" }, map: template }],
    tagName: "div",
  });

  test("a paragraph inside a repeated card takes no block either", async () => {
    resetWorkspaceWithTab(list({ children: [{ children: ["x"], tagName: "p" }], tagName: "div" }));
    activeTab.value!.session.selection = [["children", 0, "map", "children", 0]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    const template = templateOf(childAt(activeTab.value?.doc.document, 0));
    expect(childrenOf(template).map((c) => (isString(c) ? "" : c.tagName))).toEqual(["p", "img"]);
    expect(childrenOf(childAt(template, 0))).toEqual(["x"]);
  });

  test("a block clicked in on a paragraph that is the repeated item lands after the list", async () => {
    resetWorkspaceWithTab(list({ children: ["x"], tagName: "p" }));
    activeTab.value!.session.selection = [["children", 0, "map"]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    const root = activeTab.value?.doc.document;
    expect(childAt(root, 1).tagName).toBe("img");
    const template = templateOf(childAt(root, 0));
    expect(childrenOf(template)).toEqual(["x"]);
  });

  test("a block clicked in on a paragraph that is a switch case lands after the switch", async () => {
    resetWorkspaceWithTab({
      children: [{ cases: { a: { children: ["x"], tagName: "p" } }, tagName: "section" }],
      tagName: "div",
    });
    activeTab.value!.session.selection = [["children", 0, "cases", "a"]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    expect(childAt(activeTab.value?.doc.document, 1).tagName).toBe("img");
  });

  test("with no place beside the paragraph, nothing is inserted", async () => {
    resetWorkspaceWithTab({ cases: { a: { children: ["x"], tagName: "p" } }, tagName: "div" });
    activeTab.value!.session.selection = [["cases", "a"]];
    await renderElements();
    const before = structuredClone(toRaw(activeTab.value!.doc.document));
    hostElement('[data-block-tag="img"]').click();
    expect(toRaw(activeTab.value!.doc.document)).toEqual(before);
  });

  test("two cards clicked with a paragraph selected land in the order clicked", async () => {
    resetWorkspaceWithTab({ children: [{ children: ["x"], tagName: "p" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="img"]').click();
    hostElement('[data-block-tag="h1"]').click();
    const tags = childrenOf(activeTab.value?.doc.document).map((c) =>
      isString(c) ? "" : c.tagName,
    );
    expect(tags).toEqual(["p", "img", "h1"]);
  });

  test("a click with no open document inserts nothing rather than throwing", async () => {
    await renderElements();
    closeAllTabs();
    hostElement('[data-block-tag="p"]').click();
    expect(activeTab.value).toBeNull();
  });
});

describe("Insert panel — components", () => {
  const projectComp: ComponentEntry = {
    path: "components/my-card.json",
    props: [{ name: "title" }],
    source: "jx",
    tagName: "my-card",
  };
  const npmModuleComp: ComponentEntry = {
    modulePath: "dist/fancy-button.js",
    package: "@acme/widgets",
    props: [{ default: "go", name: "label" }],
    source: "npm",
    tagName: "fancy-button",
  };
  const npmPkgComp: ComponentEntry = {
    package: "@acme/extras",
    props: [],
    source: "npm",
    tagName: "extra-thing",
  };

  /** The tag of every component card in the Components tab. */
  function componentTags(): (string | undefined)[] {
    return dataValues("[data-component-tag]", "componentTag");
  }

  test("an empty registry leaves the Components tab teaching where components come from", async () => {
    await renderElements();
    await clickTab("components");
    expect(componentTags()).toEqual([]);
    expect(tabPanel("components").querySelector('[part="empty-message"]')?.textContent).toContain(
      "Convert to Component",
    );
    expect(tabPanel("elements").querySelector('[part="empty"]')).toBeNull();
  });

  test("npm components stay hidden unless the document enables them", async () => {
    await seedRegistry([projectComp, npmModuleComp, npmPkgComp]);
    await renderElements();
    expect(componentTags()).toEqual(["my-card"]);
    // The components are the Components tab's alone, and dnd.ts finds their rows by this container.
    expect(
      tabPanel("components").querySelector('[part="components-section"] [data-component-tag]'),
    ).not.toBeNull();
    expect(tabPanel("elements").querySelector("[data-component-tag]")).toBeNull();
    // The document uses nothing, so the one project component is under Other Components.
    expect(sectionNames().at(-1)).toBe("components-global");
  });

  test("an $elements entry naming package/modulePath enables that one component", async () => {
    await seedRegistry([projectComp, npmModuleComp, npmPkgComp]);
    resetWorkspaceWithTab({
      $elements: ["@acme/widgets/dist/fancy-button.js"],
      children: [],
      tagName: "div",
    });
    await renderElements();
    const tags = componentTags();
    expect(tags).toContain("fancy-button");
    expect(tags).not.toContain("extra-thing");
    const card = hostElement('[data-component-tag="fancy-button"]');
    expect(card.getAttribute("title")).toBe("@acme/widgets: <fancy-button>");
    expect(card.querySelector('[part="component-tag"]')?.textContent).toBe("<fancy-button>");
    expect(card.querySelector('[part="element-name"]')?.textContent).toBe("fancy-button");
  });

  test("a bare package entry enables every component from that package", async () => {
    await seedRegistry([npmPkgComp, npmModuleComp]);
    resetWorkspaceWithTab({
      $elements: ["@acme/extras"],
      children: [],
      tagName: "div",
    });
    await renderElements();
    expect(componentTags()).toEqual(["extra-thing"]);
  });

  test("the filter applies to component tag names", async () => {
    await seedRegistry([projectComp]);
    await renderElements();
    await typeFilter("zzz");
    expect(componentTags()).toEqual([]);
    await typeFilter("card");
    expect(host.querySelector('[data-component-tag="my-card"]')).not.toBeNull();
  });

  test("clicking a component card inserts an instance that sets no prop", async () => {
    await seedRegistry([npmModuleComp]);
    resetWorkspaceWithTab({
      $elements: ["@acme/widgets/dist/fancy-button.js"],
      children: [],
      tagName: "div",
    });
    await renderElements();
    hostElement('[data-component-tag="fancy-button"]').click();
    const children = childrenOf(activeTab.value?.doc.document);
    expect(children).toEqual([{ tagName: "fancy-button" }]);
  });

  test("a component card is a named button that Enter and Space insert", async () => {
    await seedRegistry([projectComp]);
    await renderElements();
    const card = hostElement('[data-component-tag="my-card"]');
    expect(card.getAttribute("role")).toBe("button");
    expect(card.getAttribute("tabindex")).toBe("0");
    expect(card.getAttribute("aria-label")).toBe("my-card");
    expect(card.querySelector('[part="element-card-preview"]')?.hasAttribute("inert")).toBe(true);
    for (const key of ["Enter", " "]) {
      card.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
    }
    expect(childrenOf(activeTab.value?.doc.document).length).toBe(2);
  });

  test("a click with a slotless component selected lands after it, not inside it", async () => {
    await seedRegistry([projectComp]);
    resetWorkspaceWithTab({ children: [{ tagName: "my-card" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    expect(childrenOf(activeTab.value?.doc.document)).toEqual([
      { tagName: "my-card" },
      { tagName: "h1", textContent: "New h1" },
    ]);
  });

  test("a click with a slotted component selected fills its slot", async () => {
    await seedRegistry([{ ...projectComp, slots: [{ name: "" }] }]);
    resetWorkspaceWithTab({ children: [{ children: [], tagName: "my-card" }], tagName: "div" });
    activeTab.value!.session.selection = [["children", 0]];
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    expect(childrenOf(activeTab.value?.doc.document)).toEqual([
      { children: [{ tagName: "h1", textContent: "New h1" }], tagName: "my-card" },
    ]);
  });

  test("a click imports the component, exactly as a drop of the same card does (§5.7)", async () => {
    await seedRegistry([projectComp]);
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "pages/index.json" });
    await renderElements();
    hostElement('[data-component-tag="my-card"]').click();
    expect(activeTab.value?.doc.document.$elements).toEqual([
      { $ref: "../components/my-card.json" },
    ]);
    // A second click inserts a second instance and imports nothing twice.
    hostElement('[data-component-tag="my-card"]').click();
    expect(childrenOf(activeTab.value?.doc.document)).toHaveLength(2);
    expect(activeTab.value?.doc.document.$elements).toHaveLength(1);
  });

  test("one undo removes a clicked component and its import", async () => {
    await seedRegistry([projectComp]);
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "pages/index.json" });
    await renderElements();
    hostElement('[data-component-tag="my-card"]').click();
    undo(activeTab.value!);
    expect(childrenOf(activeTab.value?.doc.document)).toHaveLength(0);
    expect(activeTab.value?.doc.document.$elements).toBeUndefined();
  });

  test("an HTML element click imports nothing", async () => {
    await seedRegistry([projectComp]);
    resetWorkspaceWithTab({ children: [], tagName: "div" }, { documentPath: "pages/index.json" });
    await renderElements();
    hostElement('[data-block-tag="h1"]').click();
    expect(activeTab.value?.doc.document.$elements).toBeUndefined();
  });
});

describe("Insert panel — component scope", () => {
  const card: ComponentEntry = {
    path: "components/card.json",
    props: [],
    source: "jx",
    tagName: "my-card",
  };
  const hero: ComponentEntry = {
    path: "components/hero.json",
    props: [],
    source: "jx",
    tagName: "my-hero",
  };
  const page = (doc: JxMutableNode) =>
    resetWorkspaceWithTab(doc, { documentPath: "pages/index.json" });

  /** The tags of the cards inside the section keyed `key`. */
  function tagsIn(key: string): (string | undefined)[] {
    return [...section(key).querySelectorAll("[data-component-tag]")].map((el) =>
      el instanceof HTMLElement ? el.dataset.componentTag : undefined,
    );
  }

  test("with no document open, one All Components section lists every listed component", async () => {
    await seedRegistry([card, hero]);
    closeAllTabs();
    await renderElements();
    expect(sectionNames()).toEqual(["text", "media", "inline", "components"]);
    expect(section("components").label).toBe("All Components");
    expect(tagsIn("components")).toEqual(["my-card", "my-hero"]);
  });

  test("a document's components are listed first under In This Document, the rest under Other Components", async () => {
    await seedRegistry([card, hero]);
    page({ children: [{ tagName: "my-hero" }], tagName: "div" });
    await renderElements();
    expect(section("components-active").label).toBe("In This Document");
    expect(section("components-global").label).toBe("Other Components");
    expect(tagsIn("components-active")).toEqual(["my-hero"]);
    expect(tagsIn("components-global")).toEqual(["my-card"]);
    expect(sectionNames().slice(-2)).toEqual(["components-active", "components-global"]);
  });

  test("a component the document only imports through $elements is In This Document", async () => {
    await seedRegistry([card, hero]);
    page({ $elements: [{ $ref: "../components/card.json" }], children: [], tagName: "div" });
    await renderElements();
    expect(tagsIn("components-active")).toEqual(["my-card"]);
    expect(tagsIn("components-global")).toEqual(["my-hero"]);
  });

  test("a component only project.json's $elements names stays under Other Components", async () => {
    await seedRegistry([card]);
    resetStudioState({
      dirs: new Map(),
      projectConfig: { $elements: [{ $ref: "./components/card.json" }] },
    });
    page({ children: [], tagName: "div" });
    await renderElements();
    expect(tagsIn("components-global")).toEqual(["my-card"]);
    expect(host.querySelector('[data-section="components-active"]')).toBeNull();
  });

  test("an empty section is not drawn", async () => {
    await seedRegistry([card]);
    page({ children: [{ tagName: "my-card" }], tagName: "div" });
    await renderElements();
    const names = sectionNames();
    expect(names).toContain("components-active");
    expect(names).not.toContain("components-global");
  });

  test("the filter applies to both sections and drops the one it empties", async () => {
    await seedRegistry([card, hero]);
    page({ children: [{ tagName: "my-hero" }], tagName: "div" });
    await renderElements();
    await typeFilter("card");
    expect(sectionNames()).not.toContain("components-active");
    expect(tagsIn("components-global")).toEqual(["my-card"]);
  });

  test("inserting an Other Components card moves it to In This Document on the next repaint", async () => {
    await seedRegistry([card, hero]);
    page({ children: [], tagName: "div" });
    await renderElements();
    hostElement('[data-component-tag="my-card"]').click();
    mountElementsPanel(panelContext(deps), host);
    await flush();
    expect(tagsIn("components-active")).toEqual(["my-card"]);
    expect(tagsIn("components-global")).toEqual(["my-hero"]);
  });

  test("each section remembers its own disclosure", async () => {
    await seedRegistry([card, hero]);
    page({ children: [{ tagName: "my-hero" }], tagName: "div" });
    await renderElements();
    await toggleSection("components-global", false);
    expect(view.elementsOpen.get("components-global")).toBe(false);
    expect(section("components-active").open).toBe(true);
    expect(section("components-global").open).toBe(false);
  });
});

describe("Insert panel — empty states", () => {
  test("a filter that matches nothing says so and offers to clear itself", async () => {
    await renderElements();
    await typeFilter("zzz");
    expect(host.querySelector('[part="empty-message"]')?.textContent).toBe(
      "Nothing here matches “zzz”.",
    );
    hostElement('[part="clear-filter"]').click();
    await flush();
    expect(view.elementsFilter).toBe("");
    expect(tabPanel("elements").querySelector('[part="empty"]')).toBeNull();
    expect(sectionNames()).toEqual(["text", "media", "inline"]);
  });

  test("a tab the filter empties offers the other tab's matches, and the offer switches tabs", async () => {
    await seedRegistry([
      { path: "components/my-card.json", props: [], source: "jx", tagName: "my-card" },
    ]);
    await renderElements();
    await typeFilter("card");
    const offer = hostElement('[part="panel"][data-tab="elements"] [part="show-other-tab"]');
    expect(offer.textContent.trim()).toBe("Show 1 matching component");
    offer.click();
    await flush();
    expect(view.insertTab).toBe("components");
    expect(tabPanel("components").active).toBe(true);
    expect(view.elementsFilter).toBe("card");
  });

  test("no offer is made when the other tab has nothing either", async () => {
    await renderElements();
    await typeFilter("zzz");
    expect(host.querySelector('[part="show-other-tab"]')).toBeNull();
  });

  test("the offer counts in the plural, and points back at Elements from Components", async () => {
    view.insertTab = "components";
    await renderElements();
    await typeFilter("head");
    expect(
      hostElement(
        '[part="panel"][data-tab="components"] [part="show-other-tab"]',
      ).textContent.trim(),
    ).toBe("Show 1 matching element");
    await typeFilter("");
    await typeFilter("e");
    expect(
      hostElement(
        '[part="panel"][data-tab="components"] [part="show-other-tab"]',
      ).textContent.trim(),
    ).toMatch(/^Show \d+ matching elements$/);
  });

  test("an empty palette teaches what the region is for, with no action to offer", async () => {
    await renderElements({ elements: {} });
    expect(tabPanel("elements").querySelector('[part="empty-message"]')?.textContent).toContain(
      "Elements you can drop onto the page live here",
    );
    expect(host.querySelector('[part="clear-filter"]')).toBeNull();
  });
});

describe("Insert panel — the mount", () => {
  test("the drags are registered once the cards are painted, and again after a filter change", async () => {
    await renderElements();
    expect(drags.elements).toBeGreaterThan(0);
    expect(drags.components).toBeGreaterThan(0);
    const before = drags.elements;
    await typeFilter("img");
    expect(drags.elements).toBeGreaterThan(before);
  });

  test("a repaint updates the standing document rather than mounting a second one", async () => {
    await renderElements();
    const first = host.querySelector('[part="palette"]');
    mountElementsPanel(panelContext(deps), host);
    await flush();
    expect(host.querySelectorAll('[part="palette"]').length).toBe(1);
    expect(host.querySelector('[part="palette"]')).toBe(first);
  });

  test("a host lit has cleared is mounted into again", async () => {
    await renderElements();
    const content = hostElement(".panel-content");
    content.replaceChildren();
    mountElementsPanel(panelContext(deps), host);
    await flush();
    await flush();
    expect(content.querySelectorAll('[part="palette"]').length).toBe(1);
  });

  test("a surface disposed while its mount is in flight never lands", async () => {
    const content = hostElement(".panel-content", makeHost());
    const handle = mountElementsSurface(content, blankValues(), NO_ACTIONS);
    handle.dispose();
    await handle.ready;
    await flush();
    expect(content.childNodes.length).toBe(0);
    expect(handle.connected()).toBe(false);
  });
});

describe("Insert panel — arrow keys", () => {
  const press = async (from: HTMLElement, key: string): Promise<Element | null> => {
    from.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
    await flush();
    return document.activeElement;
  };

  test("walk the cards of open sections, and stop at either end", async () => {
    const panel = await renderElements();
    const shown = [...panel.querySelectorAll<HTMLElement>('[part="element-card"]')].filter(
      (card) => card.closest("details")?.open !== false,
    );
    // SAFETY: the Text section alone draws more than two cards.
    const [first, second] = shown as [HTMLElement, HTMLElement];
    first.focus();
    expect(await press(first, "ArrowDown")).toBe(second);
    expect(await press(second, "ArrowUp")).toBe(first);
    expect(await press(first, "ArrowUp")).toBe(first);
    expect(await press(first, "End")).toBe(shown.at(-1)!);
    expect(await press(shown.at(-1)!, "Home")).toBe(first);
  });

  test("leave a chord on a card alone", async () => {
    const panel = await renderElements();
    const card = panel.querySelector<HTMLElement>('[part="element-card"]')!;
    card.focus();
    const chord = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      key: "End",
    });
    card.dispatchEvent(chord);
    expect(chord.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(card);
  });
});
