import "./with-dom.ts";

import { afterEach, beforeAll, describe, expect, test } from "bun:test";

import { documentStyleText, mount } from "@jxsuite/runtime";
import { findA11yDefects } from "@jxsuite/schema/a11y";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";

import { documents } from "../src/documents.ts";
import { registerUi } from "../src/index.ts";
import stylebookTabs from "../stylebook/jx-tabs.jxn?document";
import {
  applySelection,
  focusTab,
  onTabsKeydown,
  onTabsMount,
  onTabsSelect,
  syncTabs,
  tabsOf,
} from "../components/jx-tabs.jxn";
import type { TabsState } from "../components/jx-tabs.jxn";

/** Let the runtime's queued `onMount` settle. */
const flush = () =>
  new Promise((r) => {
    setTimeout(r, 0);
  });

/** The shipped stylebook page, as the document `mount` takes. */
function stylebookPage(): JxDocument {
  /* SAFETY: stylebook/jx-tabs.jxn is a Jx page document, and conformance.test.ts runs every
     stylebook page through validateDocument, so a page that is not a JxDocument fails there by
     name; the JSON import only infers the literal shape of its keys. */
  return stylebookTabs as JxDocument;
}

type TabsEl = HTMLElement & { selected: string; label: string; activation: string };
type TabEl = HTMLElement & { value: string; label: string; selected: boolean };
type PanelEl = HTMLElement & { active: boolean };

interface TabSpec {
  closable?: boolean;
  dirty?: boolean;
}

function tab(value: string, label: string, spec: TabSpec = {}): JxElement {
  const attributes: NonNullable<JxElement["attributes"]> = {
    id: `tab-${value}`,
    value,
    label,
    panel: `p-${value}`,
  };
  if (spec.closable) {
    attributes["closable"] = "";
  }
  if (spec.dirty) {
    attributes["dirty"] = "";
  }
  return { tagName: "jx-tab", attributes };
}

interface StripSpec {
  activation?: string;
  orientation?: string;
  selected?: string;
  label?: string;
  tabs?: JxElement[];
}

function strip(spec: StripSpec = {}): JxDocument {
  const attributes: NonNullable<JxElement["attributes"]> = {
    label: spec.label ?? "Inspector sections",
    selected: spec.selected ?? "design",
  };
  if (spec.activation) {
    attributes["activation"] = spec.activation;
  }
  if (spec.orientation) {
    attributes["orientation"] = spec.orientation;
  }
  return {
    tagName: "div",
    children: [
      {
        tagName: "jx-tabs",
        id: "strip",
        attributes,
        children: spec.tabs ?? [
          tab("design", "Design"),
          tab("content", "Content"),
          tab("logic", "Logic"),
        ],
      },
    ],
  };
}

let dispose: (() => void) | null = null;

interface Mounted {
  host: HTMLElement;
  tabs: TabsEl;
  rows: TabEl[];
  changes: { detail: string; selected: string }[];
  closes: string[];
  selects: string[];
}

/** The `index`th `jx-tabs` under `root`, typed with the props its document declares. */
function stripAt(root: ParentNode, index = 0): TabsEl {
  const found = root.querySelectorAll("jx-tabs")[index];
  if (!found) {
    throw new Error(`no jx-tabs #${index} was rendered`);
  }
  /* SAFETY: registerUi() in beforeAll defined jx-tabs from jx-tabs.jxn, whose state declares
     `selected`, `label` and `activation` as props, so every jx-tabs element is that class. */
  return found as TabsEl;
}

/** A strip's own tabs, typed with the props their document declares. */
function rowsOf(tabs: HTMLElement): TabEl[] {
  /* SAFETY: tabsOf() returns only `jx-tab` elements whose nearest strip is `tabs`, and
     registerUi() in beforeAll defined jx-tab from jx-tab.jxn, which declares `value`, `label` and
     `selected` as props. */
  return tabsOf(tabs) as TabEl[];
}

/** Every `jx-tab-panel` under `root`, typed with the `active` prop its document declares. */
function panelsIn(root: ParentNode): PanelEl[] {
  /* SAFETY: the selector matches only jx-tab-panel elements, and registerUi() in beforeAll defined
     jx-tab-panel from jx-tab-panel.jxn, which declares `active` as a prop. */
  return [...root.querySelectorAll("jx-tab-panel")] as PanelEl[];
}

/** A tab's close button, which jx-tab.jxn renders as a native `<button part="close">`. */
function closeOf(row: Element): HTMLButtonElement {
  const close = row.querySelector('[part="close"]');
  if (!(close instanceof HTMLButtonElement)) {
    throw new TypeError("the tab rendered no close button");
  }
  return close;
}

/** A strip event's `detail` as text, `"undefined"` for an event that carries none. */
function detailOf(event: Event): string {
  return String(event instanceof CustomEvent ? event.detail : undefined);
}

async function render(doc: JxDocument): Promise<Mounted> {
  const host = document.createElement("div");
  document.body.append(host);
  ({ dispose } = await mount(doc, host));
  await flush();
  const tabs = stripAt(host);
  const changes: { detail: string; selected: string }[] = [];
  const closes: string[] = [];
  const selects: string[] = [];
  // Both listeners sit on an ANCESTOR of the strip, never on the dispatching element. `change` and
  // `close` are documented as bubbling, and a listener on the target itself cannot tell the
  // Difference. A delegated handler on a panel container is the shape a real host uses.
  host.addEventListener("change", (e) => {
    /* SAFETY: nothing under `host` dispatches `change` but a mounted jx-tabs strip (its tabs send
       `select`, which the strip stops, and no tab holds a form control), so the target is a
       jx-tabs element, whose `selected` prop its document declares. */
    const source = e.target as TabsEl;
    changes.push({ detail: detailOf(e), selected: source.selected });
  });
  host.addEventListener("close", (e) => {
    closes.push(detailOf(e));
  });
  // `select` is the strip's INTERNAL protocol and must stop at the tablist.
  host.addEventListener("select", (e) => {
    selects.push(detailOf(e));
  });
  return { host, tabs, rows: rowsOf(tabs), changes, closes, selects };
}

/** Press a key where a keyboard would: at the focused tab, or at `fallback`. */
function key(fallback: Element, name: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  const active = document.activeElement;
  const target = active && fallback.contains(active) ? active : fallback;
  target.dispatchEvent(event);
  return event;
}

/**
 * The emitted stylesheet, by selector with the scope attribute folded back to `&`.
 *
 * Scoped to ONE element's own `data-jx` when given one: every kit element writes an `&[hidden]`
 * rule, so an unscoped map answers with whichever element rendered last and a missing rule reads as
 * a present one.
 */
function rules(el?: HTMLElement): Map<string, string> {
  const scope = el?.dataset["jx"];
  const out = new Map<string, string>();
  for (const line of documentStyleText().split("\n")) {
    const match = /^(.*?) \{ (.*) \}$/.exec(line);
    if (!match) {
      continue;
    }
    if (scope !== undefined && !match[1]!.includes(`[data-jx="${scope}"]`)) {
      continue;
    }
    out.set(match[1]!.replaceAll(/\[data-jx="[^"]+"\]/g, "&"), match[2]!);
  }
  return out;
}

const carets = (rows: TabEl[]) => rows.map((row) => row.getAttribute("tabindex"));

/**
 * What the `sync` computed last wrote, read where it lives: the HOST's own `data-selection`.
 *
 * It rode the internal `<slot part="tabs">` until slot distribution stopped leaving a node. The
 * slot is now REPLACED by the tabs it matched, so the binding's element was detached the moment the
 * strip had a tab — the effect went on firing at an orphan, which nothing in the document can see
 * and no test can read. Reading it on the host is how the test proves the effect ran at all.
 */
const mirror = (tabs: TabsEl) => tabs.dataset["selection"];

/** Put the keyboard where a Tab press would: on the one tab holding the caret. */
function enter(rows: TabEl[]): TabEl {
  const row = rows.find((one) => one.getAttribute("tabindex") === "0") ?? rows[0]!;
  row.focus();
  return row;
}
const selections = (rows: TabEl[]) => rows.map((row) => row.getAttribute("aria-selected"));

beforeAll(async () => {
  await registerUi({ theme: false });
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("jx-tabs", () => {
  test("the host IS the tablist, and the tablist owns its tabs DIRECTLY", async () => {
    /* This asked whether the `<slot>` between the strip and its tabs declared a display, because a
       generic box between a container role and the elements it owns is the trap this family is
       most likely to fall into. There is no node to ask about any more: a slot is REPLACED by the
       children it matched, so the question is answerable outright — the tabs are the tablist's own
       children, in the accessibility tree and in the selector tree, and the flex row is the
       HOST's. */
    const { tabs } = await render(strip());
    expect(tabs.getAttribute("role")).toBe("tablist");
    expect(tabs.getAttribute("aria-label")).toBe("Inspector sections");
    expect(tabs.getAttribute("aria-orientation")).toBe("horizontal");
    expect(tabs.getAttribute("tabindex")).toBe("-1");

    const rows = tabsOf(tabs);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.parentElement === tabs)).toBe(true);
    // No node stands between them: the strip's own children ARE the three tabs.
    expect([...tabs.children].map((child) => child.localName)).toEqual([
      "jx-tab",
      "jx-tab",
      "jx-tab",
    ]);
    // The definition still authors one, and it still declares nothing of its own: a `display` on
    // It would have been the box, and a document that grows a second internal node must not
    // Quietly become one either.
    const doc = documents["jx-tabs"];
    expect(doc.children).toEqual([{ tagName: "slot" }]);
    expect(rules(tabs).get("&")).toContain("display: flex");
  });

  test("nothing lints a missing label, so the element is what asserts it", () => {
    // A BOUND role makes `roleOf` return "bound" and switches the naming rules off, and `tablist`
    // Is in neither named-role set anyway — so an unnamed strip is a silent defect everywhere but
    // Here.
    const unnamed: JxDocument = {
      tagName: "div",
      children: [{ tagName: "div", attributes: { role: "tablist" } }],
    };
    expect(findA11yDefects(unnamed)).toEqual([]);

    const doc = documents["jx-tabs"];
    expect(doc.attributes?.["aria-label"]).toBe("${state.label}");
    expect(doc.state?.["label"]).toMatchObject({ default: "Tabs" });
  });

  test("exactly one tab holds the caret at rest, and the arrows move it with wrap", async () => {
    const { tabs, rows } = await render(strip({ activation: "manual" }));
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
    expect(enter(rows)).toBe(rows[0]!);

    key(tabs, "ArrowRight");
    expect(carets(rows)).toEqual(["-1", "0", "-1"]);
    key(tabs, "ArrowRight");
    key(tabs, "ArrowRight");
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
    key(tabs, "ArrowLeft");
    expect(carets(rows)).toEqual(["-1", "-1", "0"]);
    key(tabs, "Home");
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
    key(tabs, "End");
    expect(carets(rows)).toEqual(["-1", "-1", "0"]);
  });

  test("a vertical strip moves on Down and Up, and says so", async () => {
    const { tabs, rows } = await render(strip({ activation: "manual", orientation: "vertical" }));
    expect(tabs.getAttribute("aria-orientation")).toBe("vertical");
    enter(rows);
    key(tabs, "ArrowRight");
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
    key(tabs, "ArrowDown");
    expect(carets(rows)).toEqual(["-1", "0", "-1"]);
    key(tabs, "ArrowUp");
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
  });

  test("activation=auto selects as the caret lands, and dispatches one change", async () => {
    const { tabs, rows, changes } = await render(strip());
    enter(rows);
    key(tabs, "ArrowRight");
    expect(changes).toHaveLength(1);
    expect(changes[0]!.detail).toBe("content");
    expect(tabs.selected).toBe("content");
    expect(selections(rows)).toEqual(["false", "true", "false"]);
  });

  test("activation=manual moves without selecting until Enter or Space", async () => {
    const { tabs, rows, changes } = await render(strip({ activation: "manual" }));
    enter(rows);
    key(tabs, "ArrowRight");
    expect(changes).toEqual([]);
    expect(tabs.selected).toBe("design");
    expect(selections(rows)).toEqual(["true", "false", "false"]);

    key(tabs, "Enter");
    expect(changes.map((c) => c.detail)).toEqual(["content"]);
    expect(selections(rows)).toEqual(["false", "true", "false"]);

    key(tabs, "ArrowRight");
    key(tabs, " ");
    expect(changes.map((c) => c.detail)).toEqual(["content", "logic"]);
  });

  test("selected is written BEFORE change is dispatched", async () => {
    const { rows, changes } = await render(strip());
    rows[2]!.click();
    expect(changes).toEqual([{ detail: "logic", selected: "logic" }]);
  });

  test("a host write of el.selected re-syncs the tabs with no method call, twice over", async () => {
    const { tabs, rows } = await render(strip());
    expect(selections(rows)).toEqual(["true", "false", "false"]);

    tabs.selected = "logic";
    expect(selections(rows)).toEqual(["false", "false", "true"]);
    expect(carets(rows)).toEqual(["-1", "-1", "0"]);
    expect(mirror(tabs)).toBe("logic");

    // The effect runs during render and must be idempotent: the second application changes nothing.
    const before = [...selections(rows), ...carets(rows)];
    syncTabs(tabs);
    expect([...selections(rows), ...carets(rows)]).toEqual(before);
  });

  test("a selection no tab answers to leaves every tab unselected and the caret at the first", async () => {
    const { tabs, rows } = await render(strip({ selected: "" }));
    expect(selections(rows)).toEqual(["false", "false", "false"]);
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
    tabs.selected = "nothing-here";
    expect(selections(rows)).toEqual(["false", "false", "false"]);
    expect(carets(rows)).toEqual(["0", "-1", "-1"]);
  });

  test("Delete closes a closable focused tab, through the pointer's own path", async () => {
    const { tabs, rows, closes, changes } = await render(
      strip({
        activation: "manual",
        tabs: [
          tab("index", "index.page.json", { closable: true }),
          tab("about", "about.page.json"),
        ],
      }),
    );
    enter(rows);
    key(tabs, "Delete");
    expect(closes).toEqual(["index"]);
    expect(changes).toEqual([]);

    key(tabs, "ArrowRight");
    key(tabs, "Delete");
    expect(closes).toEqual(["index"]);
    expect(rows[1]!.querySelector('[part="close"]')).toBeNull();
  });

  test("a key that rose out of a nested strip is not the outer strip's to answer", async () => {
    const doc: JxDocument = {
      tagName: "div",
      children: [
        {
          tagName: "jx-tabs",
          id: "strip",
          attributes: { label: "Inspector sections", selected: "design" },
          children: [
            tab("design", "Design"),
            tab("content", "Content"),
            { tagName: "jx-tabs", attributes: { label: "Nested", selected: "" } },
          ],
        },
      ],
    };
    const { tabs, rows } = await render(doc);
    const inner = stripAt(document, 1);

    // The outer strip owns exactly its own tabs, and the nested one is not one of them.
    expect(rows).toHaveLength(2);
    expect(tabs.contains(inner)).toBe(true);

    enter(rows);
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(carets(rows)).toEqual(["0", "-1"]);
  });

  test("a strip with no tabs answers no key at all", async () => {
    const { tabs } = await render(strip({ tabs: [] }));
    const event = key(tabs, "ArrowRight");
    expect(event.defaultPrevented).toBe(false);
    expect(mirror(tabs)).toBe("design");
  });

  test("a key the strip does not own is left to the page", async () => {
    const { tabs } = await render(strip());
    const event = key(tabs, "PageDown");
    expect(event.defaultPrevented).toBe(false);
  });

  test("ArrowLeft from outside any tab wraps to the last, and Enter from there is the page's", async () => {
    const { tabs, rows, changes } = await render(strip({ activation: "manual" }));
    // Nothing is focused, so no tab is under the caret and there is nothing to activate. The strip
    // Did nothing, so it must not claim the key either.
    const commit = key(tabs, "Enter");
    expect(commit.defaultPrevented).toBe(false);
    expect(changes).toEqual([]);
    tabs.blur();
    for (const row of rows) {
      row.blur();
    }
    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(carets(rows)).toEqual(["-1", "-1", "0"]);
  });

  test("the handlers ignore an event whose currentTarget is not a strip", () => {
    const scope: TabsState = { selected: "design" };
    const other = document.createElement("div");
    document.body.append(other);
    let seen = 0;
    other.addEventListener("change", () => {
      seen += 1;
    });
    other.addEventListener("keydown", (e) => {
      onTabsKeydown(scope, e);
    });
    other.addEventListener("select", (e) => {
      onTabsSelect(scope, e);
    });
    other.addEventListener("jx-ready", (e) => {
      onTabsMount(scope, e);
    });
    other.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    other.dispatchEvent(new CustomEvent("select", { detail: "logic" }));
    other.dispatchEvent(new CustomEvent("jx-ready"));
    expect(scope.selected).toBe("design");
    expect(seen).toBe(0);
    expect(applySelection(scope)).toBe("design");
  });

  test("the shipped stylebook page selects on a click, and its panels follow", async () => {
    // The kit's own demonstration, mounted. A stylebook page is schema-validated and linted by
    // Conformance and MOUNTED BY NOTHING, so a handler shaped in a way the runtime hands its
    // Positional arguments to — a `parameters`-declaring `$prototype: "Function"` in `state` —
    // Writes `undefined` back into `selected` and blanks every panel on the first click, with
    // Every gate green. This is what mounts it.
    const host = document.createElement("div");
    document.body.append(host);
    ({ dispose } = await mount(stylebookPage(), host, { base: "jx-ui:/stylebook/" }));
    await flush();
    const auto = stripAt(host);
    const rows = rowsOf(auto);
    rows[1]!.click();
    await flush();
    expect(auto.selected).toBe("content");
    expect(auto.getAttribute("selected")).toBe("content");
    expect(selections(rows)).toEqual(["false", "true", "false"]);
    // The three panels of the automatic strip: exactly one is showing.
    const panels = panelsIn(host);
    expect(panels.map((panel) => panel.hasAttribute("hidden"))).toEqual([true, false, true]);
  });

  test("closing the current tab leaves the strip in the tab order", async () => {
    const { tabs, rows } = await render(strip({ selected: "content", activation: "manual" }));
    expect(carets(rows)).toEqual(["-1", "0", "-1"]);

    // Closing a tab is the one thing `closable` exists for, and the `sync` computed cannot see it:
    // It re-runs when `selected` CHANGES VALUE, and the tab set moved instead. Without a watcher
    // The strip is left with no `tabindex="0"` at all, and the host is `tabindex="-1"` — the whole
    // Tablist drops out of the tab order and no host write repairs it.
    rows[1]!.remove();
    await flush();
    const left = rowsOf(tabs);
    expect(carets(left)).toEqual(["0", "-1"]);
    expect(selections(left)).toEqual(["false", "false"]);
  });

  test("a tab that arrives after mount takes the caret its strip was already pointing at", async () => {
    const { tabs, rows } = await render(
      strip({ selected: "logic", tabs: [tab("design", "Design")] }),
    );
    expect(carets(rows)).toEqual(["0"]);

    const late = document.createElement("jx-tab");
    late.setAttribute("value", "logic");
    late.setAttribute("label", "Logic");
    // Appended to the STRIP: a distributed tab is the strip's own child, so that is where a host
    // Adding one puts it, and it is what the observer watches.
    tabs.append(late);
    await flush();
    const now = rowsOf(tabs);
    expect(now).toHaveLength(2);
    expect(carets(now)).toEqual(["-1", "0"]);
    expect(selections(now)).toEqual(["false", "true"]);
  });

  test("re-activating the tab that is already current says nothing", async () => {
    const { tabs, rows, changes } = await render(strip({ activation: "manual" }));
    // `change` means THE SELECTION MOVED. A second click on the current tab, or End pressed twice
    // From the last tab, moves nothing and must not tell a host that it did.
    rows[0]!.click();
    expect(changes).toEqual([]);
    expect(tabs.selected).toBe("design");

    enter(rows);
    key(tabs, "End");
    key(tabs, "Enter");
    key(tabs, "End");
    key(tabs, "Enter");
    expect(changes.map((c) => c.detail)).toEqual(["logic"]);
  });

  test("select is the strip's own protocol and never leaves the tablist", async () => {
    const { rows, changes, selects } = await render(strip());
    rows[1]!.click();
    expect(changes.map((c) => c.detail)).toEqual(["content"]);
    // A tab dispatches `select` and the strip answers with `change`. A host must see exactly one
    // Of those two, or a delegated listener counts every selection twice.
    expect(selects).toEqual([]);
  });

  test("a vertical strip moves the selected tab's mark to the inline edge too", async () => {
    const { tabs, rows } = await render(strip({ orientation: "vertical" }));
    const own = rules(rows[0]!);
    // The tab draws its own mark on the block edge and CANNOT see the strip's orientation from its
    // Own sheet, so the strip is what corrects it, at a specificity that beats the tab's own rule.
    expect(own.get("&")).toContain("border-block-end: 2px solid transparent");
    expect(own.get('&[aria-selected="true"]')).toContain("border-block-end-color");

    const strip_ = rules(tabs);
    const vertical = strip_.get('&[aria-orientation="vertical"]');
    expect(vertical).toContain("flex-direction: column");
    expect(vertical).toContain("border-inline-end: 1px solid");
    /* A DIRECT-CHILD form, and that is the whole of what a slot leaving no node bought here. It
       was a descendant selector because it had to cross the emulated `<slot>`, which meant a
       vertical strip also turned the marks of a HORIZONTAL strip nested inside it — the same
       defect `jx-action-group`'s seam had, and measured the same way in Chrome 152: with the loose
       form the nested strip's selected tab drew a 2px `rgb(37, 99, 235)` INLINE-end mark and no
       block-end mark at all, and with this form it keeps its own block-end one. */
    const verticalTab = strip_.get('&[aria-orientation="vertical"] > jx-tab');
    expect(verticalTab).toContain("border-inline-end: 2px solid transparent");
    expect(verticalTab).toContain("border-block-end: 0");
    expect(strip_.get('&[aria-orientation="vertical"] > jx-tab[aria-selected="true"]')).toContain(
      "border-inline-end-color: var(--jx-accent-solid)",
    );
    for (const selector of strip_.keys()) {
      if (selector.includes("jx-tab")) {
        expect(selector, selector).toContain("> jx-tab");
      }
    }
  });

  test("focusTab and syncTabs on an empty strip are no-ops", async () => {
    const { tabs } = await render(strip({ tabs: [] }));
    expect(focusTab([], 0)).toBeNull();
    expect(() => {
      syncTabs(tabs);
    }).not.toThrow();
  });
});

describe("jx-tab", () => {
  test("a tab names itself once, so the close button's own name cannot double it", async () => {
    const { rows } = await render(
      strip({ tabs: [tab("index", "index.page.json", { closable: true })] }),
    );
    const row = rows[0]!;
    expect(row.getAttribute("role")).toBe("tab");
    expect(row.getAttribute("aria-selected")).toBe("false");
    expect(row.getAttribute("aria-controls")).toBe("p-index");
    expect(row.querySelector('[part="label"]')!.textContent).toBe("index.page.json");

    // A `tab` takes its name FROM CONTENT, and the accessible name of every descendant is part of
    // That content — so the close button's own `aria-label` joins the tab's name and a reader hears
    // The file name twice ("index.page.json Close index.page.json", measured in Chrome). The tab
    // Therefore names itself explicitly, with exactly the string it draws.
    expect(row.getAttribute("aria-label")).toBe("index.page.json");
    expect(row.querySelector('[part="close"]')!.getAttribute("aria-label")).toBe(
      "Close index.page.json",
    );

    // An unlabelled tab claims no empty name.
    const { rows: bare } = await render(strip({ tabs: [{ tagName: "jx-tab" }] }));
    expect(bare[0]!.hasAttribute("aria-label")).toBe(false);
  });

  test("label written as a PROPERTY does not move the attribute selectors read", async () => {
    const { rows } = await render(strip());
    const row = rows[0]!;
    row.label = "Design 2";
    expect(row.querySelector('[part="label"]')!.textContent).toBe("Design 2");
    // The runtime does not reflect a property write back to an attribute, so a host that writes
    // `el.label` silently breaks every `getAttribute("label")` selector while looking correct.
    expect(row.getAttribute("label")).toBe("Design");
    row.setAttribute("label", "Design 3");
    expect(row.getAttribute("label")).toBe("Design 3");
    expect(row.querySelector('[part="label"]')!.textContent).toBe("Design 3");
  });

  test("the close affordance is a plain button with a jx-icon in it, and no slot anywhere", async () => {
    const { rows } = await render(
      strip({ tabs: [tab("index", "index.page.json", { closable: true, dirty: true })] }),
    );
    const row = rows[0]!;
    const close = closeOf(row);
    expect(close.localName).toBe("button");
    expect(close.getAttribute("type")).toBe("button");
    expect(close.getAttribute("aria-label")).toBe("Close index.page.json");
    expect(close.querySelector("jx-icon")).not.toBeNull();
    // A nested defined element that ships a default `<slot>` would capture the host's slot
    // Distribution, because `distributeSlots` is a plain `querySelectorAll("slot")` walk.
    expect(close.querySelector("slot")).toBeNull();
    expect(row.querySelectorAll("slot")).toHaveLength(0);
    expect(row.querySelector('[part="dirty"]')).not.toBeNull();

    // The close target draws 16px and MUST be reachable at 24 (SC 2.5.8): the tab it sits in is a
    // Target too, so the spacing exception cannot rescue an undersized one. The pseudo-element
    // Grows the hit area without moving a pixel of the layout.
    const own = rules(row);
    const target = own.get('& [part="close"]');
    expect(target).toContain("width: 16px");
    expect(target).toContain("position: relative");
    const reach = own.get('& [part="close"]::before');
    expect(reach).toContain("inset-block: -4px");
    expect(reach).toContain("inset-inline: -4px");
  });

  test("unsaved work is part of the tab's name, not only a dot", async () => {
    const { rows } = await render(
      strip({ tabs: [tab("index", "index.page.json", { closable: true, dirty: true })] }),
    );
    const row = rows[0]!;
    expect(row.getAttribute("aria-label")).toBe("index.page.json, unsaved changes");
    expect(closeOf(row).getAttribute("aria-label")).toBe("Close index.page.json");
  });

  test("a plain tab draws no dot, no close button, and pays nothing for their absence", async () => {
    const { rows } = await render(strip());
    const row = rows[0]!;
    // The `dirty` prop's whole reason for existing is that a clean tab has no mark. Nothing else
    // Says so: the dot is inside a `$switch`, and a switch with a second branch would put one on
    // Every tab in the strip.
    expect(row.querySelector('[part="dirty"]')).toBeNull();
    expect(row.querySelector('[part="close"]')).toBeNull();

    // Both `$switch` wrappers stay in the tree, empty. As flex items they would each take a gap —
    // 8px of dead trailing space on every plain tab, measured in Chrome, with the label visibly
    // Off-centre. `display: contents` means an empty one generates no box at all.
    const wrappers = ['[part="dirty-slot"]', '[part="close-slot"]'].map((part) =>
      row.querySelector(part)!,
    );
    expect(wrappers.every((one) => one.childNodes.length === 0)).toBe(true);
    expect(rules(row).get('& [part="dirty-slot"], & [part="close-slot"]')).toContain(
      "display: contents",
    );
  });

  test("Enter and Space on the close button belong to the button", async () => {
    const { tabs, rows, changes, closes } = await render(
      strip({
        selected: "index",
        tabs: [
          tab("index", "index.page.json", { closable: true }),
          tab("about", "about.page.json", { closable: true }),
        ],
      }),
    );
    const close = closeOf(rows[0]!);
    // The close button is a tab stop whenever its tab is current, so a keyboard reaches it in one
    // Press. If the strip answers Enter and Space there — selecting the tab and cancelling the
    // Default — the button is a focusable control no keyboard can operate, which is the whole of
    // WCAG 2.1.1. The strip must step aside and let the platform's own button activation run.
    close.focus();
    expect(document.activeElement).toBe(close);
    for (const name of ["Enter", " "]) {
      const event = key(tabs, name);
      expect(event.target, name).toBe(close);
      expect(event.defaultPrevented, name).toBe(false);
    }
    expect(changes).toEqual([]);
    expect(closes).toEqual([]);

    // And the pointer's path still closes, from the same button.
    close.click();
    expect(closes).toEqual(["index"]);
  });

  test("an arrow pressed inside a tab moves on from THAT tab", async () => {
    const { tabs, rows } = await render(
      strip({
        activation: "manual",
        selected: "content",
        tabs: [
          tab("design", "Design"),
          tab("content", "Content", { closable: true }),
          tab("logic", "Logic"),
        ],
      }),
    );
    const close = closeOf(rows[1]!);
    close.focus();
    // Focus genuinely reaches a tab's descendant, so the active tab is the one that CONTAINS the
    // Key's target. Resolving only exact targets would send the caret back to the first tab.
    key(tabs, "ArrowRight");
    expect(carets(rows)).toEqual(["-1", "-1", "0"]);
  });

  test("a consumer child written into a tab is not swallowed into the close button", async () => {
    const doc: JxDocument = {
      tagName: "div",
      children: [
        {
          tagName: "jx-tabs",
          attributes: { label: "Docs", selected: "index" },
          children: [
            {
              tagName: "jx-tab",
              attributes: { value: "index", label: "index.page.json", closable: "" },
              children: [{ tagName: "b", textContent: "stray" }],
            },
          ],
        },
      ],
    };
    const { rows } = await render(doc);
    const close = rows[0]!.querySelector('[part="close"]')!;
    expect(close.querySelector("b")).toBeNull();
    expect(rows[0]!.querySelector('[part="label"]')!.textContent).toBe("index.page.json");
  });

  test("clicking close dispatches close and does NOT select the tab", async () => {
    const { rows, closes, changes, tabs } = await render(
      strip({
        selected: "about",
        tabs: [
          tab("index", "index.page.json", { closable: true }),
          tab("about", "about.page.json"),
        ],
      }),
    );
    const close = closeOf(rows[0]!);
    close.click();
    expect(closes).toEqual(["index"]);
    expect(changes).toEqual([]);
    expect(tabs.selected).toBe("about");
    // The button is out of the tab order until its own tab is the current one.
    expect(close.getAttribute("tabindex")).toBe("-1");
    tabs.selected = "index";
    expect(close.getAttribute("tabindex")).toBe("0");
  });
});

describe("jx-tab-panel", () => {
  test("hidden is declared in attributes, and actually hides the panel", async () => {
    const doc: JxDocument = {
      tagName: "div",
      children: [
        {
          tagName: "jx-tab-panel",
          attributes: { id: "p-design", labelledby: "tab-design", active: "${true}" },
          children: [{ tagName: "p", textContent: "Design" }],
        },
        {
          tagName: "jx-tab-panel",
          attributes: { id: "p-content", labelledby: "tab-content" },
          children: [{ tagName: "p", textContent: "Content" }],
        },
      ],
    };
    const host = document.createElement("div");
    document.body.append(host);
    ({ dispose } = await mount(doc, host));
    await flush();
    const [shown, gone] = panelsIn(host);
    expect(shown!.getAttribute("role")).toBe("tabpanel");
    expect(shown!.getAttribute("tabindex")).toBe("0");
    expect(shown!.getAttribute("aria-labelledby")).toBe("tab-design");
    expect(shown!.hasAttribute("hidden")).toBe(false);
    expect(gone!.hasAttribute("hidden")).toBe(true);

    // A root-level `hidden` key is silently ignored — `defineElement` never runs `applyProperties`
    // On the host — so the binding must live in `attributes`, and this is what says it does.
    const def = documents["jx-tab-panel"];
    expect(def.attributes?.["hidden"]).toEqual({ $ref: "#/state/notActive" });
    expect(def.hidden).toBeUndefined();

    gone!.active = true;
    expect(gone!.hasAttribute("hidden")).toBe(false);
    shown!.active = false;
    expect(shown!.hasAttribute("hidden")).toBe(true);
  });

  test("a panel with no tab to name it carries no aria-labelledby at all", async () => {
    const doc: JxDocument = {
      tagName: "div",
      children: [{ tagName: "jx-tab-panel", attributes: { active: "${true}" } }],
    };
    const host = document.createElement("div");
    document.body.append(host);
    ({ dispose } = await mount(doc, host));
    await flush();
    // An empty `aria-labelledby` is an empty IDREF list, not an absent one: it says "named by
    // These elements" and then names none, which is worse than saying nothing.
    const panel = host.querySelector("jx-tab-panel")!;
    expect(panel.hasAttribute("aria-labelledby")).toBe(false);
    expect(panel.getAttribute("role")).toBe("tabpanel");
  });

  test("the panel declares its own display, so it also says what hidden means to it", async () => {
    const doc: JxDocument = {
      tagName: "div",
      children: [{ tagName: "jx-tab-panel", attributes: { active: "${true}" } }],
    };
    const host = document.createElement("div");
    document.body.append(host);
    ({ dispose } = await mount(doc, host));
    await flush();
    const emitted = rules(host.querySelector<HTMLElement>("jx-tab-panel")!);
    expect(emitted.get("&")).toContain("display: block");
    expect(emitted.get("&[hidden]")).toContain("display: none");
  });
});
